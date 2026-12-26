const NAMES: Readonly<Record<string, string>> = { 'ssh-ed25519': 'Ed25519', 'ssh-rsa': 'RSA', 'ssh-mldsa44-ed25519': 'ML-DSA-44 + Ed25519' };

/** A key algorithm as it is spoken of: "Ed25519", "RSA", "ECDSA 256". */
export const keyName = (type: string): string => NAMES[type] ?? type.replace(/^ecdsa-sha2-nistp(\d+)$/, 'ECDSA $1');
