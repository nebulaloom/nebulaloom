import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export interface EncryptedBlob {
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
  updatedAt: string;
}

export interface SecretVaultStore {
  get(key: string): Promise<EncryptedBlob | null>;
  set(key: string, value: EncryptedBlob): Promise<void>;
  setIfAbsent?(key: string, value: EncryptedBlob): Promise<boolean>;
  delete(key: string): Promise<void>;
  listKeys(prefix: string): Promise<string[]>;
}

class InMemoryVaultStore implements SecretVaultStore {
  private readonly map = new Map<string, EncryptedBlob>();

  async get(key: string): Promise<EncryptedBlob | null> {
    return this.map.get(key) ?? null;
  }
  async set(key: string, value: EncryptedBlob): Promise<void> {
    this.map.set(key, value);
  }
  async setIfAbsent(key: string, value: EncryptedBlob): Promise<boolean> {
    if (this.map.has(key)) return false;
    this.map.set(key, value);
    return true;
  }
  async delete(key: string): Promise<void> {
    this.map.delete(key);
  }
  async listKeys(prefix: string): Promise<string[]> {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}

/**
 * Namespace-isolated AES-256-GCM Secret Vault.
 * Uses authenticated envelope encryption with namespace AAD so ciphertexts
 * cannot be transplanted across plugin boundaries.
 */
export class SecretVault {
  private readonly masterKey: Buffer;
  private readonly store: SecretVaultStore;

  constructor(masterKeySecret: string, store?: SecretVaultStore) {
    if (!masterKeySecret || masterKeySecret.length < 16) {
      throw new Error('Vault master key must be at least 16 characters');
    }
    this.masterKey = createHash('sha256').update(masterKeySecret).digest();
    this.store = store ?? new InMemoryVaultStore();
  }

  private fullKey(namespace: string, key: string): string {
    if (!/^[a-z0-9._:-]+$/i.test(namespace) || !/^[a-z0-9._:-]+$/i.test(key)) {
      throw new Error('Invalid vault namespace or key');
    }
    return `${namespace}::${key}`;
  }

  async setSecret(namespace: string, key: string, plaintext: string): Promise<void> {
    const compositeKey = this.fullKey(namespace, key);
    const blob = this.encryptBlob(compositeKey, plaintext);
    await this.store.set(compositeKey, blob);
  }

  private encryptBlob(compositeKey: string, plaintext: string): EncryptedBlob {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    cipher.setAAD(Buffer.from(compositeKey, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: encrypted.toString('base64'),
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Atomic multi-replica create-if-absent secret retrieval.
   * Guarantees concurrent replicas converge on the exact single persisted secret in the backing store.
   */
  async getOrCreateSecret(
    namespace: string,
    key: string,
    generatePlaintext: () => string
  ): Promise<string> {
    const existing = await this.getSecret(namespace, key);
    if (existing !== null) return existing;
    const compositeKey = this.fullKey(namespace, key);
    const candidate = generatePlaintext();
    const blob = this.encryptBlob(compositeKey, candidate);
    if (!this.store.setIfAbsent) {
      throw new Error(`Vault store does not support atomic setIfAbsent for "${compositeKey}"`);
    }
    await this.store.setIfAbsent(compositeKey, blob);
    const persisted = await this.getSecret(namespace, key);
    if (persisted === null) {
      throw new Error(`Failed to persist and read back vault secret "${compositeKey}"`);
    }
    return persisted;
  }

  async getSecret(namespace: string, key: string): Promise<string | null> {
    const compositeKey = this.fullKey(namespace, key);
    const blob = await this.store.get(compositeKey);
    if (!blob) return null;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.masterKey,
      Buffer.from(blob.iv, 'base64')
    );
    decipher.setAAD(Buffer.from(compositeKey, 'utf8'));
    decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(blob.ciphertext, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  async deleteSecret(namespace: string, key: string): Promise<void> {
    await this.store.delete(this.fullKey(namespace, key));
  }

  async listKeys(namespace: string): Promise<string[]> {
    const prefix = `${namespace}::`;
    const keys = await this.store.listKeys(prefix);
    return keys.map((k) => k.slice(prefix.length));
  }

  /** Expose a strictly scoped secret handle for a single plugin */
  scoped(pluginId: string) {
    const ns = `plugin:${pluginId}`;
    return {
      get: (key: string) => this.getSecret(ns, key),
      set: (key: string, value: string) => this.setSecret(ns, key, value),
      delete: (key: string) => this.deleteSecret(ns, key),
      listKeys: () => this.listKeys(ns),
    };
  }
}

export function redactSecrets(input: string, secrets: string[]): string {
  let output = input;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      output = output.split(secret).join('[REDACTED]');
    }
  }
  return output;
}
