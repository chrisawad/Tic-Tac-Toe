# Multiplayer relay security

Boxes, Tic-Tac-Toe and Doodle Dash share a Cloudflare TURN relay for players whose devices cannot connect directly. Copying the public game code gives a fork the multiplayer implementation. To obtain credentials for our relay, each player still has to pass verification on an approved hostname and present a valid match ticket.

## What players see

PeerJS introduces the two browsers. They first try to exchange moves directly over WebRTC. Solo games, local games, and successful direct connections skip relay verification and use no TURN bandwidth.

If the other device answers but the direct connection fails, **both ends of the connection** see **Verify to connect**. Cloudflare Turnstile checks each browser for signs of automation. It can finish automatically or ask the player to tick a checkbox. Players can choose **Cancel** to stop the connection attempt. No account, email, or password is required. Moves and rematches use the established connection. A reconnect that needs fresh relay credentials triggers a new check. [Two-player client](relay-admission.ts) · [Group client](relay-client.ts) · [Verification dialog](turnstile.ts) · [Turnstile widget modes](https://developers.cloudflare.com/turnstile/concepts/widget/)

## How a player gets relay access

1. **Claim a seat.** The host and guest establish separate sessions for a short-lived relay match. The guest proves possession of the random secret committed to when the match was created. Once both seats are claimed, each player can request a single-use ticket for their own seat. The room code, invite link, and QR code help players find each other. None grants relay access on its own.
2. **Verify the browser.** Each browser sends its ticket and Turnstile token to the shared JavaScript Worker, `public-games-turn`, which runs on Cloudflare. The Worker checks the request origin against its allowlist and validates the token directly with Cloudflare’s Siteverify service. It requires a successful result for the approved hostname, the `game_relay` action, and the expected hash of that match ID and seat session.
3. **Issue a credential.** A Cloudflare Durable Object checks the ticket’s seat and expiry, marks the verification proof as spent, consumes the ticket, and reserves one issuance in a single transaction. This prevents concurrent requests from redeeming the same proof or ticket twice. Only then does the Worker request a **one-hour TURN credential** for that browser. If verification fails or is unavailable, the Worker denies the credential. The browsers send relayed game traffic through Cloudflare TURN directly.

[Worker source](https://github.com/chrisawad/Tic-Tac-Toe/blob/main/turn-worker/worker.js) · [Ticket and quota enforcement](https://github.com/chrisawad/Tic-Tac-Toe/blob/main/turn-worker/admissions.js) · [Cloudflare token validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)

## What a public fork can access

The Worker URL and the Turnstile site key are public by design. The browser needs both. The long-lived TURN API credential and Turnstile verification secret stay in Cloudflare Worker secrets. Fork maintainers who want managed relay support should configure their own Worker URL, TURN key, and hostname-restricted Turnstile widget. Publishing changes to the shared Worker requires Cloudflare deployment access. Reading or forking a game repository grants no such access. [Worker configuration and deployment](https://github.com/chrisawad/Tic-Tac-Toe#connect-cloudflare-turn)

A copy hosted on another domain cannot obtain a token for the approved hostname just by copying the URL and site key. The current games run on `chrisawad.github.io`. The hostname check covers that host, including other paths on it. Turnstile does not authenticate a particular Git commit or identify the person playing.

The ticket and proof protect **issuance**. Once issued, the temporary TURN credential can be reused by someone who obtains it until it expires or is revoked. One-hour expiry limits that exposure. [Cloudflare credential controls](https://developers.cloudflare.com/realtime/turn/generate-credentials/)

## Limits and billing

| Control | Shared Worker policy |
| --- | --- |
| Relay match creation | 8 per IP per minute, 120 total per minute |
| Relay setup window | 5 minutes |
| Match tickets | 4 per seat per relay match, each valid for up to 1 minute |
| TURN credential issuance | 12 per IP per minute, 120 total per rolling hour across all games |
| Issued TURN credential | 1 hour |

## Bandwidth monitoring

Group rooms request one independent link for each guest or private TV that needs a relay. A host can start seven guest links and one TV link per minute from one address. Two credentials are required for each link. When all the devices share one IP, the group client can wait one minute and retry with a new ticket and verification. Canceling or closing the room stops pending requests. Direct links need no relay allowance.

The shared Worker checks aggregate Cloudflare TURN and SFU outbound bytes across the most recent 31 UTC dates every five minutes. It also refreshes on demand if the stored reading expires. At **600 GB** it writes a warning to Workers Logs. At **800 GB** it pauses new relay matches and credential issuance for all games. A failed or incomplete lookup also pauses issuance. The next successful reading below 800 GB allows new connections. Direct play stays available.

This requires the deployed [budget monitor](https://github.com/chrisawad/Tic-Tac-Toe/blob/main/turn-worker/budget.js), its scheduled trigger, the account ID, and a dedicated read-only Account Analytics token. See [Worker setup](https://github.com/chrisawad/Tic-Tac-Toe#connect-cloudflare-turn) for activation. Updating the web game alone does not enable monitoring.

Cloudflare includes 1,000 GB per month shared across TURN and SFU and charges $0.05 per additional GB. The monitor counts decimal GB. The rolling window can include usage from the previous billing period. A reading may lag, and issued credentials can carry traffic until expiry or revocation. The cutoff cannot guarantee a zero bill. [Realtime pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/) · [TURN usage analytics](https://developers.cloudflare.com/realtime/turn/analytics/)
