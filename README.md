# google-recaptcha-api

Verify reCAPTCHA tokens on a Node.js server using Google's [legacy SiteVerify endpoint](https://docs.cloud.google.com/recaptcha/docs/verify). This CommonJS client has no runtime dependencies.

Use this package to maintain an existing SiteVerify integration. Google recommends [CreateAssessment](https://docs.cloud.google.com/recaptcha/docs/create-assessment-website) for new and custom integrations.

[Upgrading from 1.x](#upgrading-from-1x) · [Proxies](#proxies) · [Errors](#errors)

## Install

```sh
npm install google-recaptcha-api@2
```

## Verify a web v2 form

Obtain a fresh token in the browser and submit it with the form. Keep the legacy secret on the server. Set `RECAPTCHA_SECRET` to that secret and `RECAPTCHA_HOSTNAME` to the exact hostname of the page that renders the widget, such as `app.example.com`. Both values must come from trusted server configuration.

Save this example as `verify-captcha.cjs` in your application.

```js
const GoogleReCaptcha = require('google-recaptcha-api')

const secret = process.env.RECAPTCHA_SECRET
const expectedHostname = process.env.RECAPTCHA_HOSTNAME

if (!secret || !secret.trim() || !expectedHostname || /[\s*/?#:@]/.test(expectedHostname)) {
    throw new Error('Check the server reCAPTCHA configuration')
}

const client = new GoogleReCaptcha(secret)

module.exports = async function verifyCaptcha(token, trustedClientIp) {
    try {
        const result = await client.validate(token, trustedClientIp)
        return result.success === true && result.hostname === expectedHostname
    } catch (error) {
        // Record only a safe error category in internal metrics if needed.
        return false
    }
}
```

In your request handler, pass the submitted `g-recaptcha-response` to the helper. **Await the result and stop the protected operation unless it is exactly `true`.** The client cannot determine which website your application trusts. Never derive the expected hostname from an incoming header or form field.

This example covers standard web v2. Integrations that use actions, scores or mobile package names need their own checks. Keep secrets, tokens, IP addresses, proxy credentials and raw provider responses out of logs.

## API

### `new GoogleReCaptcha(secret, host)`

- `secret` is the nonblank string for your SiteVerify key.
- `host` is an optional verification server hostname, with an optional port. The default is `www.google.com`. Google also supports `www.recaptcha.net`. Changing this value selects the destination. Configure network proxies separately.
- A custom gateway receives the secret and token. Use a trusted, fixed hostname. Exclude schemes, paths, credentials, queries and fragments. Never let a request choose the gateway.

### `client.validate(response, remoteip)`

Returns a Promise. `response` is the nonblank token from the browser. `remoteip` is an optional client IP string. Only supply it if your server can establish the address reliably. Omit it when unsure. The client leaves out `undefined`, `null` and `''`.

Each call makes at most one HTTPS form POST to `/recaptcha/api/siteverify`. The 20-second deadline includes proxy negotiation, TLS and reading the response. The client follows no redirects and makes no automatic retries.

A valid response resolves to the Google object, including additional fields. **`success: false` resolves normally.** Deny the operation and inspect Google's [error codes](https://developers.google.com/recaptcha/docs/verify) internally. A configuration failure such as `invalid-input-secret` needs operator attention. A token error such as `timeout-or-duplicate` requires a fresh token.

Google tokens are single-use and expire after two minutes. Prevent duplicate form submissions in your application. Even when a request times out, Google may have consumed the token. Obtain a new token before trying again.

## Proxies

The client reads these environment variables for each validation, without requiring a Node.js proxy flag.

| Setting | Behavior |
| --- | --- |
| `https_proxy` or `HTTPS_PROXY` | First nonempty value wins, lowercase first. Supply an HTTP or HTTPS proxy URL such as `http://proxy.example.com:8080`. The proxy must allow CONNECT to the verification host and port. |
| `no_proxy` or `NO_PROXY` | Lowercase takes precedence when nonempty. Use a comma-separated list of exact hostnames, leading-dot suffixes or `*`. Use lowercase DNS names without ports. `.example.com` matches subdomains only. |

Traffic goes directly to the destination when the proxy is unset or excluded. `HTTP_PROXY` alone does not configure this client. A failed tunnel rejects the request without a direct fallback. Keep TLS verification enabled. Basic proxy credentials travel to the proxy, so use HTTPS to a trusted proxy when the network is untrusted.

## Errors

A rejected Promise has an `error.code`. Stop the operation on any exception. Use the code for diagnostics instead of matching error message text.

| Code | Meaning |
| --- | --- |
| `CAPTCHA_CONFIG` | Missing or blank secret, invalid verification host or invalid proxy configuration. |
| `CAPTCHA_INPUT` | Missing or blank token, or an invalid input type. |
| `CAPTCHA_NETWORK` | Connection, proxy tunnel or TLS failure, including an interrupted response. |
| `CAPTCHA_TIMEOUT` | The 20-second request deadline elapsed. |
| `CAPTCHA_HTTP` | The verification endpoint returned a status other than 200, including a redirect. |
| `CAPTCHA_INVALID_RESPONSE` | The body exceeded 64 KiB, JSON parsing failed, `success` was missing or non-boolean, or a success result contained conflicting error information. |

A successful result must omit `error` and either omit `error-codes` or supply an empty array. A success result with `message` equal to `Over free quota.` also rejects.

## Upgrading from 1.x

1. **Check the route first.** Version 1 sent secrets and tokens in a GET query. Version 2 uses an HTTPS POST with an `application/x-www-form-urlencoded` body. Update custom gateways to accept this request directly, without redirects. Proxies that only forward absolute URLs need CONNECT support.
2. **Update the package explicitly.** Run the [install command](#install), review the dependency tree with `npm ls google-recaptcha-api flexible-axios` and commit your updated lockfile. An existing `^1.0.0` range stays on 1.x. Version 2 removes `flexible-axios` and no longer inherits its shared headers. Other packages can still bring it into your application.
3. **Review call sites.** The constructor and `validate` signatures are unchanged. Omitted IP addresses are now left out of the form. Handle rejections for invalid input, non-200 responses and malformed payloads. Old handlers that relied on `null`, strings or automatic redirects need updating.
4. **Test before switching traffic.** Confirm your actual proxy route, an allowed hostname, a mismatched hostname and failure handling. Google's [public v2 test keys](https://developers.google.com/recaptcha/docs/faq) always pass verification. Use a dedicated test site to check real rejection and expiry. Never submit one token to both versions.
5. **Prepare a safe fallback.** If verification becomes unavailable, pause protected submissions until a verified route is restored. Keep the check enabled and require fresh tokens. Review historical URL logs for sensitive fields and rotate any exposed secret.

## Development

Run `npm ci` and `npm test` with Node.js and the OpenSSL command-line tool. Tests use local HTTPS and proxy fixtures with a temporary certificate. The CI matrix covers Node.js 22, 24 and 26.

## License

[MIT](./LICENSE)
