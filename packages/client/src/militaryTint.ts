/** 与 THREE.Color 相同的 sRGB→线性转换，供 UI 图标等不需要渲染库的模块使用。 */
function srgbToLinear(channel: number): number {
  return channel < 0.04045
    ? channel * 0.0773993808
    : Math.pow(channel * 0.9478672986 + 0.0521327014, 2.4);
}

/** 保留底图明暗。独立材质在蒙皮前取得局部坐标，纹饰随衣料一起移动。 */
export function militaryTint(base: number): [number, number, number] {
  return [
    srgbToLinear(((base >> 16) & 255) / 255),
    srgbToLinear(((base >> 8) & 255) / 255),
    srgbToLinear((base & 255) / 255),
  ];
}
