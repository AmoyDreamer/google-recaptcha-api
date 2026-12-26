'use strict'

const { test, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const { once } = require('node:events')
const { inspect } = require('node:util')
const GoogleReCaptcha = require('..')

const address = '127.0.0.1'
const tls = { cert: readFileSync(process.env.NODE_EXTRA_CA_CERTS), key: readFileSync(process.env.TEST_KEY) }
const secret = 'test-secret +&=/?#% 文'
const token = 'test-token +&=/?#% 字'
const accepted = { success: true, hostname: 'app.example', score: 0.9, extra: 'preserve' }
const calls = []
const tunnels = []
const sockets = new Set()
let respond, proxyMode, client, host, proxyURL, secureProxyURL

const origin = https.createServer(tls, async (request, response) => {
    let body = ''
    for await (const data of request) body += data
    calls.push({ method: request.method, path: request.url, headers: request.headers, body })
    respond(response)
})

function proxy(server) {
    server.on('request', (req, res) => res.writeHead(403).end())
    server.on('connect', (request, socket) => {
        tunnels.push({ path: request.url, auth: request.headers['proxy-authorization'] })
        socket.on('error', () => socket.destroy())
        socket.once('end', () => socket.end())
        if (proxyMode === 'stall') {
            if (server === secure) socket.write('HTTP/1.1 200 OK\r\n\r\n')
            return socket.resume()
        }
        if (proxyMode === 'drop') return socket.destroy()
        // The test proxy can only connect to this process's TLS fixture.
        if (proxyMode === 'denied' || (request.url !== host && request.url !== 'wrong.test:443')) {
            socket.resume()
            return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        }
        const upstream = net.connect(origin.address().port, address, () => {
            socket.write('HTTP/1.1 200 OK\r\n\r\n')
            socket.pipe(upstream).pipe(socket)
        })
        // pipe() pauses its source when the destination closes. Drain through the client FIN.
        upstream.once('close', () => socket.resume())
        socket.once('close', () => upstream.destroy())
        upstream.on('error', () => socket.destroy())
    })
    return server
}

const plain = proxy(http.createServer())
const secure = proxy(https.createServer(tls))
const servers = [origin, plain, secure]

before(async () => {
    for (const server of servers) {
        server.on('connection', socket => {
            sockets.add(socket)
            socket.once('close', () => sockets.delete(socket))
            socket.on('error', () => socket.destroy())
        })
        server.listen(0, address)
        await once(server, 'listening')
    }
    host = address + ':' + origin.address().port
    proxyURL = 'http://' + address + ':' + plain.address().port
    secureProxyURL = 'https://' + address + ':' + secure.address().port
    client = new GoogleReCaptcha(secret, host)
})

beforeEach(() => {
    for (const key of ['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy']) delete process.env[key]
    respond = res => res.end(JSON.stringify(accepted))
    proxyMode = 'allow'
    calls.length = tunnels.length = 0
})

after(() => {
    for (const socket of sockets) socket.destroy()
    for (const server of servers) server.close()
})

function failure(code) {
    return error => {
        assert.ok(error instanceof Error)
        assert.equal(error.code, code)
        assert.doesNotMatch(inspect(error) + JSON.stringify(error), /test-secret|test-token|proxy-pass|upstream-detail/)
        return true
    }
}

test('CommonJS constructor, validate signature, Promise and full response', async () => {
    assert.equal(GoogleReCaptcha.length, 2)
    assert.equal(client.validate.length, 2)
    const pending = client.validate(token, '2001:db8::1')
    assert.ok(pending instanceof Promise)
    assert.deepEqual(await pending, accepted)
    assert.equal(calls.length, 1)
    const wire = calls[0]
    assert.equal(wire.method, 'POST')
    assert.equal(wire.path, '/recaptcha/api/siteverify')
    assert.match(wire.headers['content-type'], /^application\/x-www-form-urlencoded\b/i)
    assert.equal(Number(wire.headers['content-length']), Buffer.byteLength(wire.body))
    assert.deepEqual([...new URLSearchParams(wire.body)], [
        ['secret', secret], ['response', token], ['remoteip', '2001:db8::1']
    ])
})

test('absent IP omitted, concurrent submissions isolated, no secret in inspection', async () => {
    assert.doesNotMatch(inspect(client) + JSON.stringify(client), /test-secret/)
    await Promise.all([undefined, null, ''].map((ip, i) =>
        new GoogleReCaptcha('key' + i, host).validate('token' + i, ip)))
    assert.deepEqual(calls.map(c => c.body).sort(), [0, 1, 2].map(i => 'secret=key' + i + '&response=token' + i))
})

test('explicit business refusal remains data', async () => {
    const result = { success: false, 'error-codes': ['timeout-or-duplicate'] }
    respond = res => res.end(JSON.stringify(result))
    assert.deepEqual(await client.validate(token), result)
})

test('invalid inputs reject before transmission', async () => {
    for (const invalid of [null, '', ' ', 123, ['value']]) {
        await assert.rejects(client.validate(invalid), failure('CAPTCHA_INPUT'))
        await assert.rejects(new GoogleReCaptcha(invalid, host).validate(token), failure('CAPTCHA_CONFIG'))
    }
    await assert.rejects(client.validate(token, {}), failure('CAPTCHA_INPUT'))
    assert.equal(calls.length, 0)
})

for (const [name, value] of [
    ['invalid JSON', 'upstream-detail'], ['null', 'null'], ['empty', ''], ['missing flag', '{}'],
    ['string flag', '{"success":"false"}'], ['quota', '{"success":true,"message":"Over free quota."}'],
    ['conflict', '{"success":true,"error-codes":["invalid-input-response"]}'],
    ['error field', '{"success":true,"error":null}'], ['malformed errors', '{"success":true,"error-codes":{}}'],
    ['oversized body', JSON.stringify({ success: true, extra: 'a'.repeat(65536) })]
]) {
    test('rejects ' + name, async () => {
        respond = res => res.end(value)
        await assert.rejects(client.validate(token), failure('CAPTCHA_INVALID_RESPONSE'))
        assert.equal(calls.length, 1)
    })
}

for (const status of [201, 204, 302, 307, 429, 503]) {
    test('rejects HTTP ' + status + ' without forwarding or retrying', async () => {
        respond = res => res.writeHead(status, { location: '/next' }).end('upstream-detail')
        await assert.rejects(client.validate(token), failure('CAPTCHA_HTTP'))
        assert.equal(calls.length, 1)
    })
}

test('rejects HTTP 101 and closes the connection directly and through proxies', { timeout: 10000 }, async () => {
    respond = res => res.writeHead(101, { Connection: 'Upgrade', Upgrade: 'example' }).end()
    for (const [index, url] of [null, proxyURL, secureProxyURL].entries()) {
        if (url) process.env.HTTPS_PROXY = url
        await assert.rejects(client.validate(token), failure('CAPTCHA_HTTP'))
        assert.equal(calls.length, index + 1)
        assert.equal(tunnels.length, index)
        await Promise.all(Array.from(sockets, socket => once(socket, 'close')))
    }
})

test('disconnect preserves network error text and drops transport details', async () => {
    respond = res => res.destroy()
    await assert.rejects(client.validate(token), error => {
        assert.equal(error.message, 'google-recaptcha-api: network error, please try again later.')
        return failure('CAPTCHA_NETWORK')(error)
    })
    assert.equal(calls.length, 1)
})

for (const kind of ['HTTP', 'HTTPS']) {
    test(kind + ' proxy receives CONNECT and auth only, then end-to-end TLS', async () => {
        const url = new URL(kind === 'HTTP' ? proxyURL : secureProxyURL)
        url.username = 'user'
        url.password = 'proxy-pass%3Aa'
        process.env.HTTPS_PROXY = url.href
        assert.deepEqual(await client.validate(token), accepted)
        assert.deepEqual(tunnels, [{ path: host, auth: 'Basic ' + Buffer.from('user:proxy-pass:a').toString('base64') }])
        assert.equal(calls.length, 1)
        assert.equal(calls[0].headers['proxy-authorization'], undefined)
        assert.equal(calls[0].path, '/recaptcha/api/siteverify')
    })
}

test('lowercase proxy takes precedence, exact host and wildcard bypass proxy', async () => {
    process.env.HTTPS_PROXY = 'invalid-proxy'
    process.env.https_proxy = proxyURL
    process.env.NO_PROXY = 'unrelated.example'
    await client.validate(token)
    process.env.no_proxy = 'other.example, ' + address
    await client.validate(token)
    process.env.no_proxy = '*'
    await client.validate(token)
    assert.equal(tunnels.length, 1)
    assert.equal(calls.length, 3)
})

test('invalid proxy is never silently ignored', async () => {
    process.env.HTTPS_PROXY = 'socks://127.0.0.1:1'
    await assert.rejects(client.validate(token), failure('CAPTCHA_CONFIG'))
    assert.equal(calls.length, 0)
})

for (const mode of ['denied', 'drop']) {
    test('proxy ' + mode + ' prevents direct fallback', async () => {
        process.env.HTTPS_PROXY = proxyURL
        proxyMode = mode
        await assert.rejects(client.validate(token), failure('CAPTCHA_NETWORK'))
        assert.equal(calls.length, 0)
        assert.equal(tunnels.length, 1)
    })
}

test('default and alternative host reach the configured proxy with no query', async () => {
    process.env.HTTPS_PROXY = proxyURL
    for (const target of [undefined, 'www.recaptcha.net', 'gateway.example.test:8443']) {
        await assert.rejects(new GoogleReCaptcha(secret, target).validate(token), failure('CAPTCHA_NETWORK'))
    }
    assert.deepEqual(tunnels.map(t => t.path), [
        'www.google.com:443', 'www.recaptcha.net:443', 'gateway.example.test:8443'
    ])
    assert.equal(calls.length, 0)
})

test('rejects credentials, paths, URLs and delimiters in the host', async () => {
    process.env.HTTPS_PROXY = proxyURL
    for (const value of ['https://' + host, 'user@' + host, host + '/', host + '?', host + '#', host + '\n']) {
        await assert.rejects(new GoogleReCaptcha(secret, value).validate(token), failure('CAPTCHA_CONFIG'))
    }
    assert.equal(tunnels.length + calls.length, 0)
})

test('an incomplete response is a transport error', async () => {
    respond = res => {
        res.writeHead(200, { 'content-length': 999 })
        res.write('{"success":true}')
        res.socket.end()
    }
    await assert.rejects(client.validate(token), failure('CAPTCHA_NETWORK'))
})

test('a tunnel to a TLS server with the wrong certificate fails closed', async () => {
    process.env.HTTPS_PROXY = proxyURL
    await assert.rejects(new GoogleReCaptcha(secret, 'wrong.test').validate(token), failure('CAPTCHA_NETWORK'))
    assert.equal(calls.length, 0)
    assert.equal(tunnels.length, 1)
})

test('deadline closes the CONNECT, TLS and response sockets', { timeout: 30000 }, async () => {
    respond = res => res.write('{"success":')
    const pending = [client.validate(token)]
    process.env.HTTPS_PROXY = proxyURL
    proxyMode = 'stall'
    pending.push(client.validate(token))
    // Trigger the second tunnel on a separate proxy, stalled after CONNECT.
    process.env.HTTPS_PROXY = secureProxyURL
    pending.push(client.validate(token))
    await Promise.all(pending.map(request => assert.rejects(request, failure('CAPTCHA_TIMEOUT'))))
    assert.equal(calls.length, 1)
    assert.equal(tunnels.length, 2)
    for (let i = 0; sockets.size && i < 100; ++i) {
        await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(sockets.size, 0)
})
