'use strict'

// Use an ephemeral, loopback-only certificate. Trust it only in the test child.
const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'captcha-tls-'))
const cert = path.join(tmp, 'cert.pem')
const key = path.join(tmp, 'key.pem')
const config = path.join(tmp, 'openssl.cnf')
try {
    fs.writeFileSync(config, [
        '[req]', 'prompt=no', 'distinguished_name=dn', 'x509_extensions=ext',
        '[dn]', 'CN=127.0.0.1', '[ext]', 'subjectAltName=IP:127.0.0.1',
        'extendedKeyUsage=serverAuth', 'basicConstraints=critical,CA:FALSE'
    ].join('\n') + '\n')
    execFileSync('openssl', [
        'req', '-newkey', 'rsa:2048', '-x509', '-nodes', '-days', '1',
        '-keyout', key, '-out', cert, '-config', config
    ], { stdio: 'ignore' })
    const child = spawnSync(process.execPath, ['--test', '--test-reporter=spec', path.join(__dirname, 'verify.test.js')], {
        stdio: 'inherit',
        env: { PATH: process.env.PATH, NODE_EXTRA_CA_CERTS: cert, TEST_KEY: key }
    })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 1
} finally {
    fs.rmSync(tmp, { recursive: true, force: true })
}
