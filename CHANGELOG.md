# Changelog

## 2.0.0

[Upgrade from 1.x](./README.md#upgrading-from-1x) · [Error codes](./README.md#errors)

### Breaking changes

- SiteVerify requests now use HTTPS form POST. Custom gateways must accept the form at `/recaptcha/api/siteverify`. Redirects are rejected to avoid forwarding credentials or replaying tokens.
- HTTP and HTTPS proxies must support CONNECT. A tunnel failure stops the request. The 20-second deadline covers the entire request, including proxy and TLS setup.
- Invalid local inputs and configuration reject the validation Promise. Non-200 responses, malformed JSON, missing or non-boolean `success`, conflicting success results and bodies over 64 KiB also reject. Callers relying on `null` or raw strings must handle errors.
- Removed `flexible-axios` and its transitive dependencies. The client no longer picks up shared headers configured through that package.

### Fixes and additions

- Encode form values and omit an absent `remoteip`. The verification URL no longer carries the secret, token or IP address.
- Expose six diagnostic categories through `error.code`. Close the request and tunnel on timeout.
- Add automated HTTPS, proxy and error-handling tests for Node.js 22, 24 and 26.

The CommonJS export, `new GoogleReCaptcha(secret, host)` and `validate(response, remoteip)` remain available. Valid provider responses, including `success: false`, still resolve to the original object.

## 1.0.0

Initial Node.js client for Google reCAPTCHA SiteVerify.
