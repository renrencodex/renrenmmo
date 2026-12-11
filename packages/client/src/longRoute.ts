import { isWalkable } from '@mmo/shared';
import type { GameMap, Pathfinder, Point } from '@mmo/shared';

const GRID = 32;
const CONNECT_RADIUS = 70;
interface Graph { points: Point[]; links: { to: number; cost: number }[][] }
const graphs = new WeakMap<GameMap, Graph>();
type Finder = Pick<Pathfinder, 'findPath' | 'lineOfSight'>;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);

function walkableNear(map: GameMap, at: Point): Point | null {
  const x = Math.floor(at.x), z = Math.floor(at.z);
  for (let radius = 0; radius <= 8; radius++) for (let dz = -radius; dz <= radius; dz++)
    for (let dx = -radius; dx <= radius; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== radius) continue;
      const point = { x: x + dx + .5, z: z + dz + .5 };
      if (isWalkable(map, point.x, point.z)) return point;
    }
  return null;
}

function graphFor(map: GameMap, finder: Finder): Graph {
  const previous = graphs.get(map);
  if (previous) return previous;
  const points: Point[] = [], links: Graph['links'] = [], grid = new Map<string, number>();
  const add = (point: Point) => { const id = points.length; points.push(point); links.push([]); return id; };
  const connect = (a: number, b: number) => {
    if (!finder.lineOfSight(points[a].x, points[a].z, points[b].x, points[b].z)) return;
    const cost = distance(points[a], points[b]);
    links[a].push({ to: b, cost }); links[b].push({ to: a, cost });
  };
  for (let z = GRID / 2; z < map.size; z += GRID) for (let x = GRID / 2; x < map.size; x += GRID) {
    const point = walkableNear(map, { x, z });
    if (point) grid.set(`${Math.floor(x / GRID)}:${Math.floor(z / GRID)}`, add(point));
  }
  for (let z = 0; z < Math.ceil(map.size / GRID); z++) for (let x = 0; x < Math.ceil(map.size / GRID); x++) {
    const a = grid.get(`${x}:${z}`);
    if (a === undefined) continue;
    for (const [dx, dz] of [[1, 0], [0, 1], [1, 1], [-1, 1]]) {
      const b = grid.get(`${x + dx}:${z + dz}`);
      if (b !== undefined) connect(a, b);
    }
  }
  // 跨河只通过桥面连通；网格节点不会凭空跨过水格。
  for (const bridge of map.bridges) {
    const z = bridge.z + bridge.d / 2;
    const ids = [
      walkableNear(map, { x: bridge.x - 4, z }),
      walkableNear(map, { x: bridge.x + bridge.w / 2, z }),
      walkableNear(map, { x: bridge.x + bridge.w + 4, z }),
    ].map(point => point && add(point));
    if (ids[0] !== null && ids[1] !== null) connect(ids[0], ids[1]);
    if (ids[1] !== null && ids[2] !== null) connect(ids[1], ids[2]);
    for (const id of ids) if (id !== null) for (let other = 0; other < points.length - 3; other++) {
      if (distance(points[id], points[other]) <= CONNECT_RADIUS) connect(id, other);
    }
  }
  const graph = { points, links };
  graphs.set(map, graph);
  return graph;
}

function nearConnections(graph: Graph, finder: Finder, at: Point): { id: number; path: Point[]; cost: number }[] {
  const nearby = graph.points.map((point, id) => ({ id, distance: distance(point, at) }))
    .filter(entry => entry.distance <= CONNECT_RADIUS)
    .sort((a, b) => a.distance - b.distance).slice(0, 12);
  const result: { id: number; path: Point[]; cost: number }[] = [];
  for (const { id } of nearby) {
    const point = graph.points[id];
    const path = finder.findPath(at.x, at.z, point.x, point.z);
    if (path) result.push({ id, path, cost: path.reduce((sum, p, index) => index ? sum + distance(path[index - 1], p) : 0, 0) });
    if (result.length >= 4) break;
  }
  return result;
}

function graphPath(graph: Graph, start: number, goal: number): number[] | null {
  const count = graph.points.length;
  const cost = new Float64Array(count).fill(Infinity);
  const parent = new Int32Array(count).fill(-1);
  const visited = new Uint8Array(count);
  const open = [start]; cost[start] = 0;
  while (open.length) {
    let best = 0, bestScore = Infinity;
    for (let i = 0; i < open.length; i++) {
      const id = open[i];
      const score = cost[id] + distance(graph.points[id], graph.points[goal]);
      if (score < bestScore) { bestScore = score; best = i; }
    }
    const current = open.splice(best, 1)[0];
    if (current === goal) {
      const route: number[] = [];
      for (let id = goal; id !== -1; id = parent[id]) route.push(id);
      return route.reverse();
    }
    if (visited[current]) continue;
    visited[current] = 1;
    for (const link of graph.links[current]) {
      const next = cost[current] + link.cost;
      if (next >= cost[link.to]) continue;
      cost[link.to] = next; parent[link.to] = current; open.push(link.to);
    }
  }
  return null;
}

/** 大地图导航的稀疏路网；每一段仍须使用普通寻路和 moveTo。 */
export function longRoute(map: GameMap, finder: Finder, from: Point, target: Point): Point[] | null {
  if (!map.expansion) return null;
  const graph = graphFor(map, finder);
  const starts = nearConnections(graph, finder, from);
  const ends = nearConnections(graph, finder, target);
  let result: Point[] | null = null, best = Infinity;
  for (const start of starts) for (const end of ends) {
    const ids = graphPath(graph, start.id, end.id);
    if (!ids) continue;
    const middle = ids.map(id => graph.points[id]);
    const path = [...start.path, ...middle.slice(1, -1), ...end.path.slice().reverse()];
    const length = path.reduce((sum, p, index) => index ? sum + distance(path[index - 1], p) : 0, 0);
    if (length < best) { best = length; result = path; }
  }
  return result;
}
