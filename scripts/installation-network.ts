import { isIP } from "node:net";

export interface NetworkSettings {
  webSubnet: string;
  webAddress: string;
  ingressSubnet: string;
  webMcpAddress: string;
  gatewayPublicAddress: string;
  exchangeSubnet: string;
  gatewayPrivateAddress: string;
  protocolAddress: string;
}
// Local Compose defaults, not external service endpoints. Operators may
// replace all three blocks together; validateNetwork checks subnet/peer ownership.
function composeBlock(octet: number) {
  const base = `172.31.${octet}.`;
  return { subnet: base + "0/28", first: base + "2", second: base + "3" };
}
const web = composeBlock(252);
const ingress = composeBlock(254);
const exchange = composeBlock(253);
export const defaultNetwork: NetworkSettings = {
  webSubnet: web.subnet,
  webAddress: web.first,
  ingressSubnet: ingress.subnet,
  webMcpAddress: ingress.first,
  gatewayPublicAddress: ingress.second,
  exchangeSubnet: exchange.subnet,
  gatewayPrivateAddress: exchange.first,
  protocolAddress: exchange.second,
};
export function ipv4Number(value: unknown): number {
  if (typeof value !== "string" || isIP(value) !== 4) {
    throw new Error("INVALID_NETWORK_ADDRESS");
  }
  return value
    .split(".")
    .reduce((result, part) => result * 256 + Number(part), 0);
}
export function webDynamicRange(settings: NetworkSettings): string {
  // Keep the fixed Web address outside the half assigned dynamically to API and OAuth.
  const [a, b, c, base] = settings.webSubnet.split("/")[0]?.split(".") ?? [];
  const host = Number(settings.webAddress.split(".")[3]);
  const first = Number(base);
  return `${a}.${b}.${c}.${host < first + 8 ? first + 8 : first}/29`;
}
export function validateNetwork(value: unknown): NetworkSettings {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== Object.keys(defaultNetwork).length ||
    Object.keys(value).some((key) => !(key in defaultNetwork))
  ) {
    throw new Error("INVALID_NETWORK_SETTINGS");
  }
  const settings = value as NetworkSettings;
  const blocks = new Set<number>();
  const listeners = new Set<number>();
  for (const [subnet, peers] of [
    [settings.webSubnet, [settings.webAddress]],
    [
      settings.ingressSubnet,
      [settings.webMcpAddress, settings.gatewayPublicAddress],
    ],
    [
      settings.exchangeSubnet,
      [settings.gatewayPrivateAddress, settings.protocolAddress],
    ],
  ] as const) {
    const parts = subnet?.split("/");
    if (parts?.length !== 2 || parts[1] !== "28") {
      throw new Error("REQUIRES_DISTINCT_28_BIT_COMPOSITION_NETWORKS");
    }
    const block = ipv4Number(parts[0]);
    if (block % 16 !== 0 || blocks.has(block)) {
      throw new Error("OVERLAPPING_COMPOSITION_NETWORKS");
    }
    blocks.add(block);
    for (const peer of peers) {
      const current = ipv4Number(peer);
      if (
        current <= block + 1 ||
        current >= block + 15 ||
        listeners.has(current)
      ) {
        throw new Error("INVALID_NETWORK_PEER_MAPPING");
      }
      listeners.add(current);
    }
  }
  return settings;
}
