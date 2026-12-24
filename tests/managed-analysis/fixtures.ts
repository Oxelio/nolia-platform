/// <reference types="node" />
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";

import {
  type Descriptor,
  envelope,
  type Receipt,
} from "../../packages/shared/managed-analysis/dist/index.js";
export const cases = [
  ["Planifie le pilote d’une exposition fictive. CHOIX-234-A.", "planifier"],
  ["Compare deux idées d’exposition fictive. CHOIX-234-B.", "explorer"],
  ["Au sujet de cette exposition fictive…", "ambigu"],
  ["Combien font sept plus cinq ?", "autre"],
] as const;
export const privateOriginal =
  "Nous avons choisi l’exposition « Cerf-volant ».\n\n\tPrépare trois étapes pour son pilote.  \nNote réservée à l’atelier : ORIGINAL-234.\n";
export function fixture(
  origin = "https://nolia.example.test",
  at = Date.now(),
) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const d: Descriptor = {
    origin,
    installation: "fixture-lab",
    model: "fictional:fixture",
    generation: "fixture-1",
    issuer: "fixture-owner-desk",
    publicKey: publicKey.export({ format: "jwk" }).x ?? "",
    qualifiedUntil: at + 86400000,
  };
  function receipt(
    text: string,
    subject = "fictional-owner",
    extras: Partial<Omit<Receipt, "signature">> = {},
    signedDescriptor: Descriptor = d,
  ): Receipt {
    const r = {
      ref: randomUUID(),
      subject,
      scope: "fixture-material",
      issuer: d.issuer,
      issuedAt: at - 1000,
      expiresAt: at + 899000,
      ...extras,
    };
    return {
      ...r,
      signature: sign(
        null,
        envelope(signedDescriptor, r, text),
        privateKey,
      ).toString("base64url"),
    };
  }
  function body(text: string, subject = "fictional-owner") {
    return {
      attemptId: randomUUID(),
      expiresAt: at + 28000,
      revision: 1,
      configVersion: d.generation,
      authority: receipt(text, subject),
      text,
    };
  }
  return { d, receipt, body, at };
}
