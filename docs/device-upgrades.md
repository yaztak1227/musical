# Playback across devices

For Fire TV and phone playback controls, select **LAN** under **Connection** on the desktop. For song requests only, choose **Guests**. All devices must be on the same local network.

## Continue playback on Fire TV or PC

Open the Fire TV Player view. On the PC, choose the connected Fire TV in Settings and select **Continue on Fire TV**. On Fire TV, press down from the Player transport controls to reach **Continue on PC**. When the receiving player loads the track and position, the originating player pauses. A paused track stays paused on the receiving device.

Handoff carries the selected track, the configured queue order and the playback position. It uses the currently connected desktop library and an awake TV player. Fire TV appears in the desktop list while its TV route is open and polling the local server. If loading or confirmation fails, the transfer expires and the original player can continue. TV playback streams the existing library audio over the LAN connection.

## Fire TV library controls

- The Albums view switches between albums and saved playlists. Once you choose a collection, the Tracks view lists its tracks and the Player view retains its own queue while you browse.
- Press down from the Player transport to reach the favorite button and Mood Mix. Rating values are retained when changing the favorite flag. Favorites are shared with the desktop library.
- Mood Mix offers calm, upbeat and melancholy presets. It recommends tracks from the local lyrics search index and starts a TV queue. The desktop prepares that index automatically as it loads the library.

## Phone remote and party invitations

- Open **Phone remote** in LAN settings for a compact view of the PC's current track, queue, transport, seek and volume controls. The transport stays at the bottom of the phone screen. Audio plays on the PC.
- The host selects **Guests** or **LAN** and starts **Party mode** and shares its invitation link or QR code. Each guest can search the active library and append songs to the end of the desktop queue. The guest page provides search and queue additions. It does not alter the selected output, change transport, remove tracks or edit the library.
- Guests share the host's session. Additions enter the primary queue in the order the local server accepts them. Retrying the same submission after a connection error does not add a second copy. A session accepts up to 100 additions. Ending the session, disabling LAN access or restarting the local server invalidates its invitation. Previously added tracks stay in the queue.
- **Guests** keeps the standard library, phone remote, Fire TV, media and player commands private. The party page is available only while the session is live. Searching and adding require the current invitation token. Ending the party or switching out of Guests invalidates that link. Restarting Musical returns this mode to **Private**.
- **LAN** also makes the full browser interface available on the network. Choose it only on a trusted network. Anyone with the live party link can use that invitation.

See the Fire TV protocol for endpoint details. [Fire TV Display Protocol](firetv-display-protocol.md#playback-handoff-and-tv-controls)
