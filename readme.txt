# UNO LAN

UNO for 2-10 players on different devices (laptops, phones, tablets) connected to the same Wi-Fi or office network. Works fully offline. No internet and no `npm install` needed: the server uses only Node.js built-in modules.

## Files

| File | Purpose |
|---|---|
| `server.js` | HTTP + WebSocket server (run this) |
| `game.js` | All UNO rules and game state (runs on the server only, so nobody can cheat) |
| `index.html` | Page layout and styling |
| `client.js` | Browser code: draws the cards and sends your moves |
| `package.json` | Lets you run `npm start` (optional) |

## Steps to play

1. **Install Node.js** (version 18 or newer) on ONE computer, the host: https://nodejs.org (choose LTS). Check with `node -v`.
2. **Put all the files in one folder**, for example `uno`.
3. **Start the server** from that folder:
   ```
   cd uno
   node server.js
   ```
   It prints addresses like `http://192.168.1.25:3000`.
4. **Open that address** in a browser on the host and on every other device (phones, laptops). All devices must be on the same network.
5. Everyone **enters a name and taps Join**. The first player in the lobby is the host (👑) and presses **Start game**.
6. Play! Tap a glowing card to play it, or tap the draw pile to draw.

## Rules implemented

- Standard 108-card deck, 7 cards each.
- Match the top card by colour or number/symbol.
- **Skip**, **Reverse** (acts as Skip with 2 players), **Draw Two** (next player draws 2 and loses their turn).
- **Wild** (choose a colour) and **Wild +4** (next player draws 4 and loses their turn; only legal if you have no card of the current colour).
- If you can't play, draw one card. If it is playable you may play it, otherwise press **Pass**.
- **UNO!**: press the UNO button when you have 2 or fewer cards. If you drop to one card without calling it, any other player can press **Catch** before the next player moves, and you draw 2.
- The round ends when someone empties their hand. They score points for the cards left in the others' hands (numbers = face value, action cards = 20, wilds = 50). Scores carry across rounds.
- Disconnected players keep their seat and can rejoin by reopening the page. If it is a disconnected player's turn, anyone can press **Skip away player**.

## If other devices cannot connect

1. **Firewall on the host:** allow Node.js / port 3000.
   - Windows: when the popup appears on first run, tick "Private networks" and Allow. Or run in an admin Command Prompt:
     `netsh advfirewall firewall add rule name="UNO" dir=in action=allow protocol=TCP localport=3000`
   - macOS: System Settings > Network > Firewall > allow incoming for Node.
   - Linux: `sudo ufw allow 3000/tcp`
2. **Wi-Fi client isolation:** some office Wi-Fi blocks devices from talking to each other (guest networks especially). Test with a phone. If it fails, use a phone hotspot or a small router that all players join, with the server running on a laptop connected to it.
3. **Different port:** `PORT=4000 node server.js` (Windows PowerShell: `$env:PORT=4000; node server.js`).
4. Use the host's IP exactly as printed by the server, including `:3000`.

## Ideas for later

- Multiple rooms with room codes
- Stacking +2 / +4 house rule, 7-0 swap rule
- Challenge rule for Wild +4
- Card-play animations and sound effects
- Bots to fill empty seats