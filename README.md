# zlayer-cli

ZeroLayer in your terminal. Run Claude Code and Codex on hundreds of models from one account, with private values masked on your own computer before a request leaves it.

This repository holds two packages: the command `zlayer`, and [`zlayer-sdk`](sdk/README.md), the TypeScript client it is built on.

## Install

```bash
curl -fsSL https://zlayer.run/install.sh | sh
```

On macOS and Linux, with Node.js 22.12 or newer. [The script](install.sh) takes the newest [release](https://github.com/zlayerprotocol/zlayer-cli/releases), compares its checksum, unpacks it in `~/.local/share/zlayer` and links `zlayer` in a folder of your `PATH`. It needs no password and installs nothing else.

Run the same line to update. To remove it, run `zlayer logout`, then delete that folder and the link that `which zlayer` shows.

## Start

```bash
zlayer login
zlayer run claude
```

`zlayer login` shows eight letters and opens `space.zlayer.run`. Compare the letters with those on the page, set a monthly limit if you want one, and approve. The terminal then holds a key of its own, so no key is copied or pasted. Over SSH, or with `--no-browser`, it prints the address to open.

`zlayer run claude` starts the Claude Code you already have. Its settings files stay as they are, and what follows its name goes to Claude Code:

```bash
zlayer run claude -p "Explain this repository"
zlayer run --model openai/gpt-6.2-sol codex
```

When the tool closes, `zlayer` says how many requests were sent and how many private values stayed on your computer.

## What is masked

```bash
echo "Ask sam@zlayer.run about 0x8b03ee41a9a731495677bda11a1c4690059b52a1" | zlayer mask
```

```
Ask [EMAIL_1] about [WALLET_1]
```

`zlayer mask` prints a text as it would be sent, and sends nothing. In `run`, `ask` and `proxy` the same happens to every request, and the values are put back in the answer and in what a coding tool is asked to run. The model works with the placeholders. Your files get the real values.

| Kind | What is found |
| --- | --- |
| `secret` | API keys and tokens in the formats of their makers, private keys, recovery phrases, passwords in addresses, in headers and next to a name such as `password` |
| `wallet` | EVM addresses |
| `email` | Email addresses, except those that nobody reads, such as `noreply@` |
| `phone` | Numbers with their country code |
| `card`, `iban` | Card numbers and IBANs with a correct check digit |
| `ip` | Public IPv4 addresses |

Values are found by their form. A name, a street address or a secret in a form that is not on this list is sent as written, and so are pictures and PDF files. List your own words, one to a line, in `~/.config/zlayer/words.txt`, or in a file that you name with `--terms`:

```bash
zlayer mask notes.txt --terms clients.txt
```

`--keep wallet,ip` leaves kinds as they are, for work where the model has to see them. `--no-mask` sends everything as it is.

## Ask a model

```bash
zlayer ask "What does a Merkle proof show?"
git diff | zlayer ask --model anthropic/claude-sonnet-5.6 "Review this change"
zlayer models claude
```

`zlayer models` lists the models your key may call, with their prices for a million tokens.

## Other tools

Leave the proxy running, and let `zlayer env` print what a tool needs:

```bash
zlayer proxy
```

```bash
zlayer env opencode
```

It knows `claude`, `codex`, `opencode` and `openai`. The last one is for every program that reads `OPENAI_BASE_URL`. The proxy listens on `127.0.0.1:10196` and takes requests only with the secret in those settings.

## Keys

```bash
zlayer keys
zlayer keys rotate production --overlap 1h
zlayer keys revoke old-laptop
zlayer whoami
```

A rotated key is shown once. With an overlap, the old one keeps working for that long. `zlayer logout` signs the terminal out and revokes its key.

## Settings

| Variable | |
| --- | --- |
| `ZLAYER_API_KEY` | A key to use in place of the one from `zlayer login`, for example in CI |
| `ZLAYER_HOME` | The folder of the settings. Without it, `~/.config/zlayer` |
| `NO_COLOR` | Output without colour |

The key and the session are in `config.json` in that folder, which only your user can read. `whoami`, `keys` and `models` answer in JSON with `--json`.

## Work on it

```bash
npm install
npm run check
```

`npm run check` runs the type check, the tests and the build. The tests need no account and send nothing over the network. A push to `main` runs them on Node.js 22 and 24, and tries the installer on Linux and macOS.

To release, set the same version in `package.json`, for `zlayer-sdk` in its dependencies, and in `sdk/package.json`, then push the tag `vX.Y.Z`. `npm run bundle` makes the files of a release, and `npm run try-install` installs them as a new user would.

The documentation of ZeroLayer is at [docs.zlayer.run](https://docs.zlayer.run). The code is under the [MIT licence](LICENSE).
