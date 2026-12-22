<p align="center">
  <img src="assets/pi-grok.jpg" width="720" alt="pi-grok: Pi and Grok">
</p>

# Model providers

pi-grok is an xAI Grok OAuth provider for Pi Roam and [pi](https://pi.dev). Use your SuperGrok or X Premium subscription with OAuth to list Grok models and route requests through the CLI chat proxy.

Log in once through your browser. Tokens refresh on their own. No API keys or billing setup. Credentials stay on your machine.

<p align="center">
  <a href="#pi-install">Pi install</a> &bull;
  <a href="#pi-quick-start">Pi quick start</a> &bull;
  <a href="#pi-roam-install">Pi Roam install</a> &bull;
  <a href="#pi-roam-quick-start">Pi Roam quick start</a> &bull;
  <a href="#models">Models</a> &bull;
  <a href="#commands">Commands</a> &bull;
  <a href="#search-tools">Search tools</a> &bull;
  <a href="#configuration">Configuration</a> &bull;
  <a href="#remote--ssh">Remote / SSH</a>
</p>

## Requirements

- xAI SuperGrok or X Premium subscription
- [pi](https://pi.dev) v0.74.0 or later
- Pi Roam 1.10.0 or later for the plugin

## Install

### Pi install

```bash
pi install git:github.com/stnly/pi-grok@v0.13.1
```

Then reload:

```
/reload
```

Or clone it manually:

```bash
git clone https://github.com/stnly/pi-grok ~/.pi/agent/extensions/pi-grok
```

### Pi Roam install

```bash
pi-roam plugin install git:github.com/stnly/pi-grok@v0.13.1 --yes
```

From a local checkout:

```bash
pi-roam plugin install ~/src/pi-grok --yes
```

After editing a local plugin, run `pi-roam apply` to rebuild and reload it.

## Quick start

### Pi quick start

Log in:

```
/login
```

Choose **Use a subscription** and select **xAI (pi-grok)**. Open the verification link, enter the code, and approve access on xAI's page.

Pick a model:

```
/model xai-oauth/grok-4.7
```

`Ctrl+P` cycles models.

### Pi Roam quick start

Open `+ New → Model provider`, choose **xAI (pi-grok)**, and sign in with the device code. The provider page shows the model list, catalog refresh, and prompt cache settings. Pick a Grok model in a session's model picker after sign-in.

## Models

- **grok-4.7**
- **grok-4.7-build-fast**
- **grok-4.6**
- **grok-4.5**

Requests use the CLI chat proxy (`cli-chat-proxy.grok.com/v1`) so they count against your subscription instead of API credits. pi-grok fetches the proxy model catalog to discover new Grok ids and context windows; until that succeeds it uses the built-in list above. `/model` refreshes the catalog.

Filter or reorder models with `PI_XAI_OAUTH_MODELS`:

```bash
export PI_XAI_OAUTH_MODELS="grok-4.7,grok-4.5"
```

## Commands

- `/xai-status` shows your account, coding-data privacy state, and available model count.
- `/xai-usage` shows subscription credit usage, including used and remaining credit and the current tier.
- `/xai-privacy` toggles whether your coding data is used to train or improve xAI models. Use `/xai-privacy opt-out` or `/xai-privacy opt-in` to skip the picker.

If your organization enforces Zero Data Retention, `/xai-privacy` reports that the setting is locked.

## Search tools

Both tools are available in pi and in Pi Roam. In Pi Roam they are offered as direct model tools while a session holds the xAI (pi-grok) model provider with Use.

### x_search

The `x_search` tool lets any model search X. It is enabled by default. Disable it with:

```bash
export PI_XAI_X_SEARCH=false
```

By default the tool uses the highest `grok-M.N` model in the catalog, or `grok-4.7` when none is listed. Pin a model with:

```bash
export PI_XAI_X_SEARCH_MODEL=grok-4.6
```

### x_web_search

The `x_web_search` tool lets any model search the web through xAI's server-side web search and returns an answer with cited sources. It is enabled by default. Disable it with:

```bash
export PI_XAI_X_WEB_SEARCH=false
```

Domain filters take bare hostnames, up to 5 per call, and `allowed_domains` and `excluded_domains` cannot be combined. The model comes from `PI_XAI_WEB_SEARCH_MODEL`, then `PI_XAI_X_SEARCH_MODEL`, then the highest `grok-M.N` model. Search reasoning defaults to low effort; set `PI_XAI_SEARCH_REASONING_EFFORT` to `low`, `medium`, `high`, or `default`.

## Configuration

| Variable | Default |
|---|---|
| `PI_XAI_BASE_URL` or `XAI_BASE_URL` | `https://api.x.ai/v1` |
| `PI_XAI_OAUTH_MODELS` | all models |
| `PI_XAI_OAUTH_CALLBACK_PORT` | `56121` |
| `PI_XAI_OAUTH_CALLBACK_HOST` | `127.0.0.1` |
| `PI_XAI_OAUTH_CLIENT_ID` | built-in |
| `PI_XAI_OAUTH_SCOPE` | `openid profile email offline_access grok-cli:access api:access conversations:read conversations:write` |
| `PI_XAI_LOGIN_METHOD` | `device`; set `callback` or `browser` for the loopback callback flow |
| `PI_XAI_CLIENT_VERSION` | latest stable version from `x.ai/cli` |
| `PI_XAI_CLIENT_NAME` | `grok-shell` |
| `XAI_OAUTH_TOKEN` | unset; skips OAuth and uses a raw token |
| `PI_XAI_X_SEARCH` | `true` |
| `PI_XAI_X_SEARCH_MODEL` | highest `grok-M.N`, else `grok-4.7` |
| `PI_XAI_X_WEB_SEARCH` | `true` |
| `PI_XAI_WEB_SEARCH_MODEL` | `PI_XAI_X_SEARCH_MODEL`, else highest `grok-M.N` |
| `PI_XAI_SEARCH_REASONING_EFFORT` | `low`; `default` omits the reasoning field |

## Remote / SSH

The default device-code flow needs no port forwarding. Run `/login` on the remote machine, open the verification link in your local browser, and enter the code.

For the browser callback flow (`PI_XAI_LOGIN_METHOD=callback`), forward port 56121:

```bash
ssh -N -L 56121:127.0.0.1:56121 user@remote-host
```

If the callback port cannot be forwarded, pi-grok shows a paste prompt. Complete login in the browser and paste the final `http://127.0.0.1:.../callback?code=...` URL back into pi.

## Uninstall

```bash
pi remove git:github.com/stnly/pi-grok
```

## Credits

- [pi](https://pi.dev)
- [xAI](https://x.ai)

## License

MIT
