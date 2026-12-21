import './assets/fonts/fonts.css';
import './style.css';
import {
  CHAT_VERSION,
  CLOSE_AUTH_FAILED,
  CLOSE_PASSWORD_CHANGED,
  CLOSE_PASSWORD_UNCERTAIN,
  CLOSE_ACCOUNT_DISABLED,
  CLOSE_MAP_MISMATCH,
  CLOSE_REPLACED,
  CLOSE_SERVER_FULL,
  DEFAULT_MAP_SEED,
  defaultAppearance,
  PASSWORD_CHANGE_UNCERTAIN_MESSAGE,
} from '@mmo/shared';
import type { AuthSuccess, ServerMsg } from '@mmo/shared';
import { changePassword, clearSession, loadSession, login, logout, register, saveSession } from './api';
import { AuthScreen } from './authScreen';
import type { AuthView } from './authScreen';
import { AuthAttempt } from './authState';
import type { AuthInput, AuthMode } from './authState';
import type { CharacterEditor } from './characterEditor';
import { ControlIntro } from './controlIntro';
import type { CharacterAssets } from './entities';
import type { Game } from './game';
import { GameMenu } from './gameMenu';
import type { Hud } from './hud';
import { Net } from './net';
import { SoundPlayer } from './sound';
import { loadSettings, saveSettings, SETTINGS_KEY } from './settings';
import type { GameSettings } from './settings';

function mark(name: string): void {
  if (typeof performance !== 'undefined' && typeof performance.mark === 'function') performance.mark(name);
}

const app = document.getElementById('app') as HTMLElement;
const overlay = document.getElementById('overlay') as HTMLElement;
const auth = new AuthScreen(overlay);
const authAttempt = new AuthAttempt();
const creationRoot = document.getElementById('character-creation') as HTMLElement;
const menu = new GameMenu(document.querySelector<HTMLDialogElement>('#game-menu')!);
// 游戏内 HUD 与各面板不参与登录首屏，进入游戏前再按需加载；空闲预加载会提前取回。
let hud: Hud | null = null;
let hudPromise: Promise<Hud> | null = null;
const controlIntro = new ControlIntro(document.querySelector<HTMLDialogElement>('#control-intro')!,
  open => hud?.setExternalPanel(open), controlMode => changeSettings({ controlMode }));
let characters: CharacterAssets | null = null;
let settings = loadSettings();
// 声音从登录页就准备着：浏览器要等用户点过、按过键才让出声，登录的那一下正好算数。
const sound = new SoundPlayer(settings);

function ensureHud(): Promise<Hud> {
  if (hud) return Promise.resolve(hud);
  hudPromise ??= import('./hud').then(({ Hud }) => {
    const instance = new Hud(document.getElementById('hud') as HTMLElement, document.getElementById('banner') as HTMLElement, menu);
    instance.setSettings(settings);
    instance.onToggleSound = () => changeSettings({ sfxEnabled: !settings.sfxEnabled });
    instance.onPanelSound = () => sound.play('click');
    hud = instance;
    return instance;
  }).catch((error: unknown) => {
    hudPromise = null;
    throw error;
  });
  return hudPromise;
}

const loginSound = document.querySelector<HTMLButtonElement>('#login-sound')!;
function updateLoginSound(): void {
  loginSound.setAttribute('aria-pressed', String(settings.musicEnabled));
  loginSound.title = settings.musicEnabled ? '关闭背景音乐' : '开启背景音乐';
  loginSound.hidden = false;
}
updateLoginSound();
loginSound.onclick = () => changeSettings({ musicEnabled: !settings.musicEnabled });
menu.onChange = changeSettings;
menu.onLogout = switchAccount;
menu.password.onSubmit = async (body) => {
  const current = session;
  if (!current) return { ok: false, message: '请重新登录后修改密码。' };
  const outcome = await changePassword(current.token, body);
  // HTTP 结果与关闭通知可能以任意顺序到达，也不能影响已切换的新账号。
  if (session?.token !== current.token) return outcome;
  if (outcome.ok) returnToLogin('密码已修改，请使用新密码重新登录。', current.name, 'info');
  else if (outcome.error === 'invalid_session' || outcome.error === 'password_changed' || outcome.error === 'password_uncertain') {
    returnToLogin(outcome.message, current.name);
  }
  return outcome;
};

let session: AuthSuccess | null = loadSession();
let assetsPromise: ReturnType<typeof loadAssets> | null = null;
let creator: CharacterEditor | null = null;
let connection: Net | null = null;
let game: Game | null = null;

function changeSettings(change: Partial<GameSettings>): void {
  applySettings({ ...settings, ...change });
  saveSettings(change);
}

function applySettings(next: GameSettings): void {
  settings = next;
  sound.setSettings(settings);
  updateLoginSound();
  hud?.setSettings(settings);
  game?.setQuality(settings.quality);
  game?.setAutoAttack(settings.autoAttack);
  game?.setCombatFeedback(settings.combatFeedback);
  game?.setSpaceAction(settings.spaceAction);
  game?.setControlMode(settings.controlMode);
}

window.addEventListener('storage', (event) => {
  const key = event.key;
  if (key === null || key === SETTINGS_KEY || key.startsWith(SETTINGS_KEY + '.')) applySettings(loadSettings());
});

async function ensureCharacters(): Promise<CharacterAssets> {
  const { CharacterAssets } = await import('./entities');
  return characters ??= new CharacterAssets();
}

/** 模型与场景材质一起加载，缺少一项时用对应的默认样式。 */
async function loadAssets() {
  const [{ loadItemAssets }, { loadLandscapeTextures }, { loadNatureAssets }, { Game }, chars] = await Promise.all([
    import('./drops'), import('./terrain'), import('./natureAssets'), import('./game'), ensureCharacters(),
  ]);
  const [items, landscape, nature] = await Promise.all([
    loadItemAssets(), loadLandscapeTextures(), loadNatureAssets(), chars.load(defaultAppearance('male')),
  ]);
  return { items, landscape, nature, Game, characters: chars };
}

type Assets = Awaited<ReturnType<typeof loadAssets>>;

/** 预加载失败时清掉缓存，进入世界时还能重试；同时吞掉后台预加载产生的未处理拒绝。 */
function loadAssetsOnce(): Promise<Assets> {
  if (assetsPromise) return assetsPromise;
  const promise = loadAssets();
  assetsPromise = promise;
  promise.catch(() => { if (assetsPromise === promise) assetsPromise = null; });
  return promise;
}

auth.onAuthenticate = (mode, input) => { void authenticate(mode, input); };
auth.onEnter = enterWorld;
auth.onSwitchAccount = switchAccount;
auth.onReload = () => location.reload();
auth.onCreate = () => {
  const editor = creator, net = connection;
  if (!editor || !net) return;
  editor.requestChoice(selection => {
    if (connection !== net || auth.view !== 'creation' || auth.busy) return;
    const sent = net.send(editor.reshaping ? { t: 'confirmProfession', classId: selection.classId! } : { t: 'chooseCharacter', ...selection });
    if (sent) setBusy(true, '正在确认角色…', true);
    else auth.setMessage('连接已断开，请重新进入游戏。', 'error');
  });
};

// 静态表单保持禁用，所有提交处理器就绪后才允许输入与操作。
show(session ? 'resume' : 'login');
// 首屏渲染完成后在空闲时预加载界面、场景资源和默认地图，与玩家输入账号密码并行。
const prefetch = () => {
  void loadAssetsOnce();
  void ensureHud().catch(() => undefined);
  // 服务端通常沿用默认种子；提前在 Worker 里画好地图和小地图，进场时直接命中缓存。
  void import('./prepareMap').then(({ prepareMap }) => { void prepareMap(DEFAULT_MAP_SEED); }).catch(() => undefined);
};
if (typeof requestIdleCallback === 'function') requestIdleCallback(prefetch, { timeout: 800 });
else setTimeout(prefetch, 300);

function show(next: Exclude<AuthView, 'creation'>, text?: string, tone: 'info' | 'error' = text ? 'error' : 'info'): void {
  if (!creationRoot.hidden) creator?.close();
  auth.show(next, { name: session?.name, message: text, tone });
}

function setBusy(value: boolean, text?: string, allowReload = false): void {
  auth.setBusy(value, text, allowReload);
  if (auth.view === 'creation') creator?.setBusy(value);
}

function forgetSession(): void {
  if (session) clearSession(session.token);
  session = null;
}

function switchAccount(): void {
  const token = session?.token;
  returnToLogin();
  if (token) logout(token);
}

function returnToLogin(text?: string, name = '', tone: 'info' | 'error' = 'error'): void {
  authAttempt.reset();
  forgetSession();
  const previous = connection;
  connection = null;
  previous?.close();
  controlIntro.close();
  hud?.chat.reset();
  game?.stop();
  game = null;
  menu.password.reset();
  auth.resetCredentials(name);
  show('login', text, tone);
  auth.focusCredentials();
}

async function authenticate(action: AuthMode, { username, password }: AuthInput): Promise<void> {
  if (authAttempt.pending) return;
  setBusy(true, action === 'login' ? '正在登录…' : '正在注册…');
  const outcome = await authAttempt.run(() => action === 'login' ? login(username, password) : register(username, password));
  if (!outcome) return;
  if (!outcome.ok) {
    auth.showError(outcome);
    return;
  }
  auth.resetCredentials(username);
  session = { token: outcome.token, name: outcome.name };
  saveSession(session);
  enterWorld();
}

async function enterWorld(): Promise<void> {
  if (!session) return;
  mark('mmo:enter');
  const { token, name } = session;
  show('resume');
  setBusy(true, '正在连接服务器…', true);
  let instance: Hud;
  try {
    instance = await ensureHud();
  } catch (error) {
    console.error('界面加载失败', error);
    if (session?.token === token) show('resume', '界面加载失败，请检查网络后重试。');
    return;
  }
  if (session?.token !== token) return;
  const net = new Net();
  connection = net;
  let startupFailed = false;
  let loading = false;
  let creating = false;
  const buffered: ServerMsg[] = [];

  function failStartup(error: unknown, explanation: string): void {
    if (connection !== net) return;
    console.error(explanation, error);
    startupFailed = true;
    net.close();
    show('ended', explanation);
  }

  net.onMessage = (msg) => {
    if (connection !== net) return;
    if (msg.t === 'createCharacter') {
      creating = !msg.reshape;
      void Promise.all([import('./characterEditor'), ensureCharacters()]).then(([{ CharacterEditor }, chars]) => {
        if (connection !== net) return;
        creator ??= new CharacterEditor(creationRoot, chars);
        auth.show('creation', { reshaping: !!msg.reshape });
        creator.open(session?.name ?? '冒险者', msg.reshape);
      }).catch((err: unknown) => {
        failStartup(err, '角色界面加载失败，请检查网络后重新进入。');
      });
      return;
    }
    if (msg.t === 'creationError') {
      setBusy(false);
      auth.setMessage('角色暂时无法保存，请重试。', 'error');
      return;
    }
    // 队伍状态先于随后到达的队聊进入聊天会话，场景加载时也保持这个顺序。
    if (msg.t === 'partyState') instance.chat.setParty(msg.state?.partyId ?? null);
    if (msg.t === 'chatMessage' || msg.t === 'chatError') {
      const accepted = instance.chat.receive(msg);
      if (accepted?.channel === 'nearby' && !document.hidden) game?.showNearbySpeech(accepted.from, accepted.text);
      return;
    }
    // 场景加载期间也按网络顺序收下公告，以免后到的聊天先占用更大的消息编号。
    if (msg.t === 'systemNotice') instance.chat.receive(msg);
    if (msg.t === 'bossStatus' && msg.notice) instance.chat.receive(msg.notice);
    if (msg.t !== 'welcome') {
      if (game) game.handleMessage(msg);
      else if (loading && msg.t !== 'snap' && msg.t !== 'hit' && msg.t !== 'heal') buffered.push(msg);
      return;
    }
    mark('mmo:welcome');
    // 服务器确认新建成功后再登记，加载场景期间断线也能在下次入场继续确认。
    if (creating) controlIntro.markNew(name);
    if (msg.chatVersion === CHAT_VERSION) instance.chat.start(name, request => net.send(request));
    else instance.chat.reset();
    show('resume');
    loading = true;
    setBusy(true, '正在加载场景…', true);
    void Promise.all([
      loadAssetsOnce().then(assets => { mark('mmo:assetsReady'); return assets; }),
      import('./prepareMap').then(({ prepareMap }) => prepareMap(msg.seed)).then(prepared => { mark('mmo:mapReady'); return prepared; }),
    ]).then(([assets, prepared]) => {
      if (connection !== net) return;
      mark('mmo:assets');
      try {
        game = new assets.Game(app, net, instance, sound, assets.characters, assets.items, assets.landscape, assets.nature,
          msg.selfId, msg.seed, settings.quality, prepared.map, prepared.atlases, prepared.terrainData);
        mark('mmo:world');
        game.setAutoAttack(settings.autoAttack);
        game.setCombatFeedback(settings.combatFeedback);
        game.setSpaceAction(settings.spaceAction);
        game.setControlMode(settings.controlMode);
        for (const entry of buffered) game.handleMessage(entry);
        buffered.length = 0;
        net.send({ t: 'syncReady' });
        auth.hide();
        controlIntro.showIfPending(name);
      } catch (err) {
        failStartup(err, err instanceof Error && err.name === 'WebGLContextError' ? err.message : '游戏场景初始化失败，请重新进入。');
      }
    }, (err: unknown) => failStartup(err, '场景文件加载失败，请检查网络后点「重新进入」加载最新版本。'));
  };

  net.onClose = (code) => {
    // 切换账号后旧连接可能才收到关闭事件，不能清掉新账号的会话或画面。
    if (connection !== net) return;
    connection = null;
    const entered = game !== null;
    controlIntro.close();
    instance.chat.reset();
    game?.stop();
    game = null;
    if (startupFailed) return;
    if (code === CLOSE_PASSWORD_CHANGED) {
      returnToLogin('密码已修改，请使用新密码重新登录。', name, 'info');
    } else if (code === CLOSE_PASSWORD_UNCERTAIN) {
      returnToLogin(PASSWORD_CHANGE_UNCERTAIN_MESSAGE, name);
    } else if (code === CLOSE_ACCOUNT_DISABLED) {
      returnToLogin('账号已被禁用，请联系管理员。', name);
    } else if (code === CLOSE_AUTH_FAILED) {
      returnToLogin('登录已过期，请重新登录。', name);
    } else if (code === CLOSE_REPLACED) {
      show('ended', '这个账号在别处进入了游戏，这里的连接已断开。');
    } else if (code === CLOSE_MAP_MISMATCH) {
      show('ended', '游戏已更新，请刷新页面后进入游戏。');
    } else if (entered) {
      show('ended', '和服务器的连接断开了。');
    } else if (code === CLOSE_SERVER_FULL) {
      show('resume', '服务器人数已满，请稍后再试。');
    } else {
      show('resume', '暂时无法连接服务器，请检查网络后重试。');
    }
  };

  net.connect(token);
}
