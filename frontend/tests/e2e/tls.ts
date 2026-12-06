import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, X509Certificate } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from './servers'

export const E2E_TLS_DIR = path.join(
  REPO_ROOT,
  '.superpowers',
  'sdd',
  '2026-12-04-contas-pwa-flashcards-plan',
  'runtime',
  'e2e-tls',
)

export const E2E_CERT_PATH = path.join(E2E_TLS_DIR, 'e2e-cert.pem')
export const E2E_KEY_PATH = path.join(E2E_TLS_DIR, 'e2e-key.pem')

const MIN_VALIDITY_MS = 60 * 60 * 1000

export interface E2ETlsMaterial {
  certPath: string
  keyPath: string
  spkiSha256: string
}

/** Calcula o digest SHA-256 Base64 da SPKI do certificado PEM para allowlist do Chromium. */
export function spkiSha256FromPem(certPem: string | Buffer): string {
  const spkiDer = new X509Certificate(certPem).publicKey.export({
    type: 'spki',
    format: 'der',
  })
  return createHash('sha256').update(spkiDer).digest('base64')
}

function existingMaterialValid(): E2ETlsMaterial | null {
  if (!existsSync(E2E_CERT_PATH) || !existsSync(E2E_KEY_PATH)) {
    return null
  }
  try {
    const certPem = readFileSync(E2E_CERT_PATH)
    const keyPem = readFileSync(E2E_KEY_PATH)
    const cert = new X509Certificate(certPem)
    const key = createPrivateKey(keyPem)
    const san = cert.subjectAltName ?? ''
    const hasLoopbackIp = san.includes('IP Address:127.0.0.1')
    const hasLocalhost = san.includes('DNS:localhost')
    const validUntilMs = Date.parse(cert.validTo)
    if (!hasLoopbackIp || !hasLocalhost || !Number.isFinite(validUntilMs)) {
      return null
    }
    if (validUntilMs <= Date.now() + MIN_VALIDITY_MS || !cert.checkPrivateKey(key)) {
      return null
    }
    chmodSync(E2E_KEY_PATH, 0o600)
    return {
      certPath: E2E_CERT_PATH,
      keyPath: E2E_KEY_PATH,
      spkiSha256: spkiSha256FromPem(certPem),
    }
  } catch {
    return null
  }
}

/**
 * Garante certificado/chave autoassinados efêmeros em `.superpowers/.../runtime/e2e-tls/`
 * com SAN para `127.0.0.1` e `localhost`, sem jamais vazar a chave privada.
 */
export function ensureE2ETls(): E2ETlsMaterial {
  const existing = existingMaterialValid()
  if (existing !== null) {
    return existing
  }

  mkdirSync(E2E_TLS_DIR, { recursive: true, mode: 0o700 })
  const suffix = `${String(process.pid)}.${String(Date.now())}`
  const tmpKey = path.join(E2E_TLS_DIR, `.e2e-key.${suffix}.pem`)
  const tmpCert = path.join(E2E_TLS_DIR, `.e2e-cert.${suffix}.pem`)
  const tmpConf = path.join(E2E_TLS_DIR, `.openssl.${suffix}.cnf`)

  const opensslConfig = [
    '[req]',
    'prompt = no',
    'default_md = sha256',
    'distinguished_name = dn',
    'x509_extensions = v3_ext',
    '',
    '[dn]',
    'CN = kairyaquest-e2e',
    '',
    '[v3_ext]',
    'basicConstraints = critical,CA:FALSE',
    'keyUsage = critical,digitalSignature,keyEncipherment',
    'extendedKeyUsage = serverAuth',
    'subjectAltName = IP:127.0.0.1,DNS:localhost',
    '',
  ].join('\n')

  try {
    writeFileSync(tmpConf, opensslConfig, { mode: 0o600 })
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-keyout',
        tmpKey,
        '-out',
        tmpCert,
        '-days',
        '30',
        '-config',
        tmpConf,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    chmodSync(tmpKey, 0o600)
    chmodSync(tmpCert, 0o644)
    renameSync(tmpKey, E2E_KEY_PATH)
    renameSync(tmpCert, E2E_CERT_PATH)
  } finally {
    rmSync(tmpConf, { force: true })
    rmSync(tmpKey, { force: true })
    rmSync(tmpCert, { force: true })
  }

  const certPem = readFileSync(E2E_CERT_PATH)
  return {
    certPath: E2E_CERT_PATH,
    keyPath: E2E_KEY_PATH,
    spkiSha256: spkiSha256FromPem(certPem),
  }
}
