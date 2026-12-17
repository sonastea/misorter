import * as v from "valibot";

/** Expand compressed zeros before taking the network prefix. */
export function ipv6Network(ip: string, bits: 48 | 64) {
  if (!v.is(v.pipe(v.string(), v.ipv6()), ip)) return "unknown";
  const [left, right] = ip.split("::");
  const groups = left ? left.split(":") : [];
  if (right !== undefined) {
    const suffix = right ? right.split(":") : [];
    while (groups.length + suffix.length < 8) groups.push("0");
    groups.push(...suffix);
  }
  const prefix = groups
    .slice(0, bits / 16)
    .map((part) => parseInt(part, 16).toString(16));
  return `${prefix.join(":")}::/${bits}`;
}
