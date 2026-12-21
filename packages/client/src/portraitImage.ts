/** 只操作头像元素的样式，不引入 three.js，避免登录首屏把整个渲染库带进主包。 */
export function setPortraitImage(element: HTMLElement, image: string | null): void {
  element.classList.toggle('has-unit-portrait', image !== null);
  if (image) element.style.setProperty('--portrait-image', `url("${image}")`);
  else element.style.removeProperty('--portrait-image');
}
