'use strict'

const { URL, URLSearchParams } = require('url')
const { post, failure } = require('./transport')

const nonBlank = value => typeof value === 'string' && value.trim().length > 0

function endpoint(host) {
    // Custom gateways are trusted server configuration. Accept a host and optional port only.
    if (!nonBlank(host) || /[\s\\/?#@]/.test(host)) throw failure('CAPTCHA_CONFIG')
    try {
        const url = new URL('https://' + host)
        if (!url.hostname || url.port === '0') throw failure('CAPTCHA_CONFIG')
        return url
    } catch (_) {
        throw failure('CAPTCHA_CONFIG')
    }
}

function parseResult(body) {
    let result
    try {
        result = JSON.parse(body)
    } catch (_) {
        throw failure('CAPTCHA_INVALID_RESPONSE')
    }
    if (!result || typeof result.success !== 'boolean') throw failure('CAPTCHA_INVALID_RESPONSE')

    // Some legacy integrations only read success. Do not pass on a contradictory success.
    const errors = result['error-codes']
    if (result.success && ('error' in result || result.message === 'Over free quota.' ||
        (errors !== undefined && (!Array.isArray(errors) || errors.length)))) {
        throw failure('CAPTCHA_INVALID_RESPONSE')
    }
    return result
}

class GoogleReCaptcha {
    constructor(secret, host) {
        Object.defineProperty(this, '_secret', { value: secret, writable: true })
        this._host = host || 'www.google.com'
    }

    async validate(response, remoteip) {
        if (!nonBlank(this._secret)) throw failure('CAPTCHA_CONFIG')
        if (!nonBlank(response)) throw failure('CAPTCHA_INPUT')
        const fields = new URLSearchParams({ secret: this._secret, response })
        if (remoteip != null && remoteip !== '') {
            if (!nonBlank(remoteip)) throw failure('CAPTCHA_INPUT')
            fields.set('remoteip', remoteip)
        }
        const body = await post(endpoint(this._host), fields.toString())
        return parseResult(body)
    }
}

module.exports = GoogleReCaptcha
