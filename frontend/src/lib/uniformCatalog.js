export const schools = [{ id: "san-francisco", name: "San Francisco" }];
const sizeOrder = ["XS", "S", "M", "L", "XL", "XXL"];

export function compareSizes(a, b) {
  const numericA = /^\d+$/.test(a);
  const numericB = /^\d+$/.test(b);
  if (numericA && numericB) return Number(a) - Number(b);
  if (numericA !== numericB) return numericA ? -1 : 1;
  const indexA = sizeOrder.indexOf(a);
  const indexB = sizeOrder.indexOf(b);
  if (indexA !== -1 || indexB !== -1) return (indexA === -1 ? Infinity : indexA) - (indexB === -1 ? Infinity : indexB);
  return a.localeCompare(b, "es", { numeric: true });
}

export function snapshot(variant) {
  return Object.fromEntries(["sku", "garment", "size", "school", "sleeve", "color"]
    .filter(key => variant[key] != null).map(key => [key, variant[key]]));
}

export function description(variant) {
  return [variant.garment, variant.sleeve && `Manga ${variant.sleeve}`,
    variant.color && variant.color[0].toUpperCase() + variant.color.slice(1),
    `Talla ${variant.size}`].filter(Boolean).join(" · ").slice(0, 255);
}
