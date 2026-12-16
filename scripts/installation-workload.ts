import {
  createPrivateKey,
  createPublicKey,
  X509Certificate,
} from "node:crypto";

import { digest, requireCondition } from "./installation-config.ts";

export interface WorkloadIdentity {
  ca: string;
  caFingerprints: string[];
  leaf: string;
  key: string;
}
export function assertWorkloadLeaf(
  leaf: Pick<X509Certificate, "ca" | "subjectAltName" | "publicKey">,
  authorities: Pick<X509Certificate, "publicKey">[],
  identity: string,
): void {
  requireCondition(
    !leaf.ca &&
      leaf.subjectAltName === "DNS:" + identity &&
      authorities.every((ca) => !ca.publicKey.equals(leaf.publicKey)),
    "INVALID_WORKLOAD_LEAF_IDENTITY",
  );
}

export function workloadIdentity(
  caPem: string,
  certPem: string,
  keyPem: string,
  identity: string,
): WorkloadIdentity {
  const certificatePattern =
    /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu;
  const certificates = caPem.match(certificatePattern) ?? [];
  requireCondition(
    certificates.length >= 1 &&
      certificates.length <= 2 &&
      caPem.replace(certificatePattern, "").trim() === "",
    "WORKLOAD_CA_FILE_MUST_CONTAIN_ONLY_CERTIFICATES",
  );
  requireCondition(
    (certPem.match(certificatePattern) ?? []).length === 1 &&
      certPem.replace(certificatePattern, "").trim() === "",
    "WORKLOAD_LEAF_FILE_MUST_CONTAIN_ONLY_ITS_CERTIFICATE",
  );
  requireCondition(
    /^\s*-----BEGIN (EC PRIVATE KEY|PRIVATE KEY)-----[A-Za-z0-9+/=\r\n]+-----END \1-----\s*$/u.test(
      keyPem,
    ),
    "WORKLOAD_KEY_FILE_MUST_CONTAIN_ONLY_ITS_PRIVATE_KEY",
  );
  const authorities = certificates.map((pem) => new X509Certificate(pem));
  const cert = new X509Certificate(certPem);
  const key = createPrivateKey(keyPem);
  assertWorkloadLeaf(cert, authorities, identity);
  requireCondition(
    authorities.every((ca) => ca.ca && ca.verify(ca.publicKey)) &&
      authorities.some(
        (ca) => cert.checkIssued(ca) && cert.verify(ca.publicKey),
      ) &&
      cert.checkPrivateKey(key),
    "INVALID_WORKLOAD_IDENTITY_OR_CHAIN",
  );
  for (const current of [...authorities, cert]) {
    requireCondition(
      Date.parse(current.validFrom) <= Date.now() &&
        Date.parse(current.validTo) > Date.now() + 30 * 86_400_000,
      "WORKLOAD_CERTIFICATE_EXPIRED_OR_EXPIRING",
    );
  }
  requireCondition(
    key.asymmetricKeyDetails?.namedCurve === "prime256v1" &&
      cert.keyUsage?.includes("1.3.6.1.5.5.7.3.1") &&
      cert.keyUsage.includes("1.3.6.1.5.5.7.3.2") &&
      Date.parse(cert.validTo) - Date.parse(cert.validFrom) <= 90 * 86_400_000,
    "INVALID_WORKLOAD_KEY_USAGE_OR_VALIDITY",
  );
  const caFingerprints = authorities
    .map((ca) => ca.fingerprint256)
    .sort((a, b) => a.localeCompare(b, "en"));
  requireCondition(
    new Set(caFingerprints).size === caFingerprints.length,
    "DUPLICATE_WORKLOAD_TRUST_ANCHOR",
  );
  return {
    ca: digest(caFingerprints),
    caFingerprints,
    leaf: cert.fingerprint256,
    key: digest(
      createPublicKey(key).export({ type: "spki", format: "pem" }).toString(),
    ),
  };
}
