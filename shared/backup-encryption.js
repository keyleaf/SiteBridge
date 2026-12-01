import { z } from "zod";
import { readConfigFile } from "./config-file.js";

const encoder = new TextEncoder();
const header = {
  format: "site-bridge",
  kind: "backup",
  schemaVersion: 1,
  encrypted: true,
};
const headerFor = (kind) => ({ ...header, kind });
const aadFor = (kind) => encoder.encode(JSON.stringify(headerFor(kind)));
const envelope = z
  .object({
    meta: z
      .object({
        format: z.literal(header.format),
        kind: z.enum(["backup", "share", "export"]),
        schemaVersion: z.literal(header.schemaVersion),
        encrypted: z.literal(true),
        salt: z.string().length(24),
        iv: z.string().length(16),
      })
      .strict(),
    payload: z
      .string()
      .min(24)
      .max(32 * 1024 * 1024),
  })
  .strict();

export function readEncryptedConfig(input, kind) {
  const file = envelope.parse(input);
  if (file.meta.kind !== kind) throw new Error("配置文件用途不匹配");
  return file;
}
export const readEncryptedBackup = (input) =>
  readEncryptedConfig(input, "backup");

function base64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

const bytes = (value) =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

async function derive(password, salt) {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptConfig(file, password, kind) {
  readConfigFile(file, [kind]);
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 256
  )
    throw new Error("密码长度应为 8 到 256 个字符");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(password, salt);
  const payload = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aadFor(kind) },
    key,
    encoder.encode(JSON.stringify(file)),
  );
  return readEncryptedConfig(
    {
      meta: { ...headerFor(kind), salt: base64(salt), iv: base64(iv) },
      payload: base64(new Uint8Array(payload)),
    },
    kind,
  );
}

export async function decryptConfig(input, password, kind) {
  const { meta, payload } = readEncryptedConfig(input, kind);
  if (typeof password !== "string" || !password || password.length > 256)
    throw new Error("请输入有效的密码");
  try {
    const salt = bytes(meta.salt),
      iv = bytes(meta.iv);
    if (salt.length !== 16 || iv.length !== 12) throw new Error();
    const key = await derive(password, salt);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aadFor(kind) },
      key,
      bytes(payload),
    );
    return readConfigFile(JSON.parse(new TextDecoder().decode(plaintext)), [
      kind,
    ]);
  } catch {
    throw new Error(
      kind === "backup" ? "备份密码错误或文件已损坏" : "密码错误或文件已损坏",
    );
  }
}

export const encryptBackup = (file, password) =>
  encryptConfig(file, password, "backup");
export const decryptBackup = (file, password) =>
  decryptConfig(file, password, "backup");
