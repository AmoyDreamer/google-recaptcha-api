'use strict'

const http = require('http')
const https = require('https')
const tls = require('tls')
const { isIP } = require('net')
const { URL } = require('url')

const timeout = 20000
const maxResponseBytes = 64 * 1024

function failure(code) {
    // Never attach the underlying error, request, proxy credentials or response body.
    const message = ['CAPTCHA_NETWORK', 'CAPTCHA_TIMEOUT', 'CAPTCHA_HTTP'].includes(code)
        ? 'google-recaptcha-api: network error, please try again later.'
        : 'google-recaptcha-api: ' + code
    return Object.assign(new Error(message), { code })
}

function hostname(url) {
    return url.hostname.replace(/^\[|\]$/g, '')
}

// Keep the previous HTTPS proxy precedence and NO_PROXY exact/suffix rules.
function proxyFor(target) {
    const proxy = process.env.https_proxy || process.env.HTTPS_PROXY
    if (!proxy) return
    const skip = process.env.no_proxy || process.env.NO_PROXY || ''
    const host = hostname(target)
    if (skip.split(',').some(value => {
        const rule = value.trim()
        return rule === '*' || rule === host || (rule.startsWith('.') && host.endsWith(rule))
    })) return

    try {
        const url = new URL(proxy)
        if (!['http:', 'https:'].includes(url.protocol) || url.port === '0' ||
            url.pathname !== '/' || url.search || url.hash) throw failure('CAPTCHA_CONFIG')
        const headers = { Host: target.hostname + ':' + (target.port || 443) }
        if (url.username || url.password) {
            const credentials = decodeURIComponent(url.username) + ':' + decodeURIComponent(url.password)
            headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(credentials).toString('base64')
        }
        return {
            transport: url.protocol === 'https:' ? https : http,
            options: {
                hostname: hostname(url), port: url.port || undefined, agent: false,
                method: 'CONNECT', path: headers.Host, headers, rejectUnauthorized: true
            }
        }
    } catch (_) {
        throw failure('CAPTCHA_CONFIG')
    }
}

function post(target, body) {
    const proxy = proxyFor(target)
    return new Promise((resolve, reject) => {
        let connect, tunnel, request
        let finished = false
        // One budget covers proxy negotiation, TLS, and reading the entire response.
        const timer = setTimeout(() => finish('CAPTCHA_TIMEOUT'), timeout)
        function finish(code, data) {
            if (finished) return
            finished = true
            clearTimeout(timer)
            if (request) request.destroy()
            if (tunnel) tunnel.destroy()
            if (connect) connect.destroy()
            if (code) reject(failure(code))
            else resolve(data)
        }
        const networkError = () => finish('CAPTCHA_NETWORK')

        function read(response) {
            response.on('error', networkError)
            response.once('aborted', networkError)
            if (response.statusCode !== 200) return finish('CAPTCHA_HTTP')
            const chunks = []
            let size = 0
            response.on('data', chunk => {
                size += chunk.length
                if (size > maxResponseBytes) return finish('CAPTCHA_INVALID_RESPONSE')
                chunks.push(chunk)
            })
            response.once('end', () => {
                if (!response.complete) return networkError()
                finish(null, Buffer.concat(chunks).toString('utf8'))
            })
        }

        function send() {
            const host = hostname(target)
            const options = {
                hostname: host, port: target.port || 443, method: 'POST',
                path: '/recaptcha/api/siteverify', rejectUnauthorized: true,
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Content-Length': Buffer.byteLength(body)
                }
            }
            // A token is single-use. Never follow redirects or retry a failed tunnel.
            if (tunnel) {
                options.createConnection = () => tls.connect({
                    socket: tunnel, host, servername: isIP(host) ? '' : host, rejectUnauthorized: true
                })
            } else {
                options.agent = false
            }
            try {
                request = https.request(options, read)
                // Node hands a 101 socket to the upgrade listener instead of calling read.
                request.once('upgrade', (_response, socket) => {
                    socket.destroy()
                    finish('CAPTCHA_HTTP')
                })
                request.on('error', networkError)
                request.end(body)
            } catch (_) {
                networkError()
            }
        }

        if (!proxy) return send()
        try {
            connect = proxy.transport.request(proxy.options)
            connect.on('error', networkError)
            connect.once('connect', (response, socket, head) => {
                if (finished) return socket.destroy()
                tunnel = socket
                tunnel.on('error', networkError)
                if (response.statusCode !== 200 || head.length) return networkError()
                send()
            })
            connect.end()
        } catch (_) {
            networkError()
        }
    })
}

module.exports = { post, failure }
