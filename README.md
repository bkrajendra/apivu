<div align="center">

<img src="public/icons/128.png" alt="apiVU logo" width="96" height="96">

**cURL in. Requests out.**

apiVU is a developer-focused API testing tool that converts raw cURL commands copied from browser DevTools into an interactive API workspace.

[![CI](https://github.com/bkrajendra/apivu/actions/workflows/ci.yml/badge.svg)](https://github.com/bkrajendra/apivu/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/bkrajendra/apivu)](https://github.com/bkrajendra/apivu/releases/latest)
[![Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-install-4285F4?logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/apivu/cnefbhibneloegcfbjjecmpimfhjadme)

<img src="docs/banner.png" alt="apiVU">

</div>

Instead of manually recreating requests in Postman or Insomnia, simply paste a cURL command and apiVU automatically extracts:

- HTTP method
- URL and query parameters
- Headers 
- Cookies (forward host specific cookies)
- Authentication tokens
- Request body

You can then modify and replay requests, inspect responses, generate shell or JavaScript code, debug APIs, and experiment with real production traffic patterns in seconds.

## How to use

1. **Install** apiVU from the [Chrome Web Store](https://chromewebstore.google.com/detail/apivu/cnefbhibneloegcfbjjecmpimfhjadme), then pin it to the toolbar.
2. **Copy a request as cURL** in your browser: open DevTools → **Network**, right-click a request → **Copy** → **Copy as cURL**.
3. **Open apiVU** by clicking its toolbar icon. It opens in the side panel next to your page.
4. **Paste the cURL** into the **Paste cURL** box. The method, URL, query parameters, headers, auth, cookies and body are filled in for you.
5. **Edit the request** using the tabs. Change the URL, add or remove headers, switch auth, or choose Raw, GraphQL, Form-data, x-www-form-urlencoded, or Binary in the Body tab. Copy the body or generate shell (cURL) and JavaScript snippets from the current request.
6. **Send it.** The first time you call a host, Chrome asks you to grant access to it. Approve it, then click **Send**.
7. **Read the response** in the collapsible response panel, with **Pretty** and **Raw** views plus the response headers.
8. **Save it** to a named collection to reuse later. Search collections and requests by name, URL, method, headers or body. Import or export versioned apiVU JSON collections to share requests with your team; secrets are redacted in exports by default.

## Development

```sh
npm install
npm run dev
```

For a production build and package:

```sh
npm run compile
npm test
npm run build
npm run zip
```

Load the generated `.output/chrome-mv3` directory as an unpacked extension from `chrome://extensions`.

## Current scope

- Paste and parse common cURL commands, then review and edit method, URL, query parameters, headers, auth, cookies, and body.
- Send HTTP and HTTPS requests after granting access to that target host.
- Request and response panels in the request builder are collapsible.
- Save named collections locally, search by collection/request details, and collapse collections (closed by default).
- Import and export apiVU's versioned collection JSON to share requests across devices or with teammates.
- Import Postman Collection v2.0/v2.1 JSON files from the Collections view. Folders are flattened into request names; file fields require re-selection and non-bearer/basic auth are reported. Parsed locally, nothing is uploaded.
- Import OpenAPI 3.0/3.1 and Swagger 2.0 specs (`.json`, `.yaml`, `.yml`) from the Collections view. Each operation becomes a request using `{{baseUrl}}`, with sample bodies from the spec; the base URL, path parameters and credentials become an environment. Optional query parameters and headers are left out. OAuth2/OpenID Connect and references to other files are reported. Importing a spec again adds its requests again but keeps variable values you have set.
- Form-data and binary file selections stay in memory and must be selected again when reopening a saved request. Multipart boundaries are supplied automatically by the browser.
- GraphQL: choose **GraphQL** in the Body tab to write a query and JSON variables; they are sent as a JSON body (Content-Type added if missing), and `{{variables}}` work in both. Postman GraphQL bodies import as GraphQL requests.
- Environments: define variables (base URLs, tokens) and use them as `{{name}}` in URLs, headers, bodies and auth. Pick the active environment above the URL bar. Variables resolve only when sending, so saved requests and history keep the placeholders. Import Postman environment/globals files, or let a collection import bring its collection variables as an environment. Values are stored unencrypted on this device.
- Saved responses: **Save** stores the latest response with the request (bodies capped at 200 KB) and reopening the request shows it again. Postman sample responses are imported as examples you can switch between. Responses are stored unencrypted on this device; exports without secrets drop secret-named response headers, but bodies are always included.
- Hover a `{{variable}}` in the URL, params, headers or basic-auth username to see its resolved value (secret values stay masked unless you reveal them).
- Exported auth credentials, cookie values, source cURL, credential-bearing URLs, and common secret headers/query parameters are redacted by default. Request bodies are included and may contain secrets.
- Pasted cookie values are retained for reference but cannot be replayed as a manual `Cookie` header through Chrome Fetch. Browser-managed cookies are opt-in.
- cURL is parsed as data and is never executed. Unsupported options and shell syntax are not interpreted.

The extension does not capture page contents or browser network traffic. Saved collections remain on this device; Chrome extension storage is not encrypted by Apivu.


## Release

To release a new version:

1. **Bump the version** in `package.json` (e.g., `0.1.2` → `0.1.3`).
2. **Commit and push** to main:
   ```bash
   git add package.json
   git commit -m "release: version 0.1.3"
   git push
   ```
3. **GitHub automatically:**
   - Detects the version change, creates a tag (`v0.1.3`), and pushes it.
   - Runs verify, release, and publish jobs.
   - The publish job is held for your approval before uploading to the Chrome Web Store.
4. **Approve the run** in GitHub Actions when you're ready to publish.
5. **The update** then goes through Google's review process.