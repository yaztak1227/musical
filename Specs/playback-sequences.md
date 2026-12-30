# Playback Sequence Patterns

このメモは、再生中の曲が終端へ到達したときに次曲へ進まない再発を防ぐためのシーケンス洗い出しです。

## Core Objects

- `useAppController.ts`
  - 再生対象: `currentTrack`
  - 再生状態: `isPlaying`
  - 再生元アルバム: `playbackAlbumId`
  - プレイヤー表示用の再生元: `PlaybackSource`（`album` または `playlist` の判別可能Union）
  - 再生キュー: `playbackQueueTrackIds`
  - 終了時処理: `handleTrackEnded`
  - 次曲処理: `playNextTrack`
- `PlayerBar.tsx`
  - 表示位置: `currentTime`
  - 曲長: `duration`
  - 重複終了防止: `hasRequestedEndedRef`
  - 終了通知: `requestEnded`
  - 終了検知: `ended` event, `timeupdate`, polling timer, mock timer。ギャップレス経路では Web Audio の音声バッファ終了通知をコントローラが受ける。
  - キュー表示: `queueTracks`
  - キューPopover状態: hover表示、tap/click固定表示

## Source Preparation

- Tauri では曲切り替え後、音声のコーデックを判定してから `audio.src` を設定する。ALAC は Symphonia でデコードした PCM WAV を使い、それ以外は元ファイルを使う。
- 準備中に別の曲へ切り替わった場合、古い曲の準備結果を `audio.src` へ適用しない。
- 準備や再生に失敗した場合は、設定に従って次の再生候補へ進むか、停止してエラーを表示する。次候補を試すのは連続 5 件の失敗までとし、同一曲の再試行やキュー先頭への折り返しを含めない。
- 通常形式は元の asset URL を即時設定する。MP4 系コンテナの ALAC 判定だけを非同期で行う。曲切り替えや一時停止では先に古い再生要求をキャンセル扱いにしてから音声要素を停止し、古い `play()` の失敗を新しい曲へ適用しない。現在の再生要求で発生した予期しない失敗はエラーとして表示する。

## Queue Construction on Startup and Playback Entry

- 起動時には、保存済みのキュー順、現在曲とその出現位置、再生時刻を復元し、一時停止状態で開く。保存済みセッションを使えない場合は、復元アルバムの先頭曲を選ぶ。`isShuffle === true` の場合は残りの曲だけをシャッフルし、`isShuffle === false` の場合はアルバムの保存順を使う。
- シャッフル有効中にプレイリストの再生を開始した場合は、プレイリスト全体をシャッフルし、シャッフル後の先頭曲から再生する。
- シャッフル無効中のプレイリスト再生は、プレイリストに保存された順序をそのままキューへ使う。
- 右パネルの曲行から再生する場合、アルバム表示では表示中アルバム、プレイリスト表示では表示中プレイリストを再生元としてキューを構築する。シャッフル有効時は選択曲を先頭に保ち、同じ再生元に含まれる残りの曲だけをシャッフルする。
- `PlayerBar` のアートワーク、代替アイコン、再生元ラベル、再生元を開く操作は `PlaybackSource.type` から一貫して決定する。プレイリスト再生中も現在曲の所属アルバムはメタデータ解決に保持するが、プレイヤー表示の再生元には使用しない。
- プレイリスト由来のキューで任意のキュー曲を直接再生しても `playlistId` と `PlaybackSource.playlist` を維持し、現在曲の所属アルバムだけを更新する。

同じ曲を複数含む場合は、再生対象の行番号をキューと一緒に保持する。例えば A → B → A → C の 3 曲目を選び、シャッフルとリピートを無効にして PC と TV の間で引き継ぐと、次曲は C になる。スマートフォンは 3 曲目だけを現在曲として表示する。キューや選曲結果を保存しても再生位置は維持し、その後のラジオ補充は保存済みのリストに加えない。

## Expected End-of-Track Flow

1. 音声要素の `ended` または Web Audio のバッファ終了が通知される。
2. コントローラがスリープタイマー、リピート、キューの現在位置から次の状態を決める。
3. `repeatMode === "one"` なら、同一曲の先頭から再生する。
4. 次曲があれば再生状態を保って進む。デコード済みの次曲は現在のバッファ末尾と同じ時刻にスケジュールする。
5. 最後の曲で `repeatMode === "all"` なら、キューの先頭へ戻る。シャッフル有効時は次周をシャッフルする。
6. アルバム終了タイマーが発動した場合か、次の曲がなくリピートなしの場合は、停止して位置を 0 に戻す。

## End-of-Track State Transition

自動で次曲に進む間は、再生状態を維持する。

| Step | Track | Playback state | Primary button | Queue action |
| --- | --- | --- | --- | --- |
| 1 | Current track | Playing | Pause | None |
| 2 | Current track reaches end | Playing | Pause | Mark current track complete |
| 3 | Resolve next action | Playing | Pause | Check sleep timer, repeat mode, queue position, shuffle |
| 4a | Same track when repeat one | Playing | Pause | Seek same track to 0 |
| 4b | Next track exists | Playing | Pause | Move to next queued track |
| 4c | Last track with repeat all | Playing | Pause | Move to first queued track |
| 4d | Last track with repeat all and shuffle | Playing | Pause | Shuffle next-cycle queue, then move to first shuffled track |
| 4e | Last track with repeat off | Stopped | Play | Seek to 0 and keep current/end state resolved |
| 4f | Last track in the current album with album sleep timer | Stopped | Play | Clear the timer and seek to 0 |

## Event Emission by Layer

曲末尾到達時は、ブラウザの `HTMLAudioElement` が発火するイベントと、アプリが発火・更新する状態を分けて扱う。

### Browser / Audio Element

| Browser sequence | Event or state | Meaning | App expectation |
| --- | --- | --- | --- |
| 1 | `timeupdate` | 再生位置が更新される | `currentTime` 表示を更新する |
| 2a | `currentTime > duration` | 再生位置が曲長を超過する | `ended` 未発火でも終端として扱える |
| 2b | `audio.ended === true` | ブラウザが終了状態を持つ | 終端として扱う |
| 3 | `ended` | ブラウザが曲の自然終了を通知する | `requestEnded()` を1回だけ呼ぶ |
| 4 | `pause` | ブラウザが再生停止を通知する場合がある | アプリ側の停止状態と矛盾させない |
| 5 | `loadedmetadata` | 次曲のメタデータが読み込まれる | 次曲の `duration` を反映する |
| 6 | `play` / `playing` | 次曲の再生が開始される | UIを再生中へ戻す |

ブラウザ実装や音源状態によって、`timeupdate` が先に終端を示す場合と `ended` が先に来る場合がある。アプリはどちらの順序でも同じ終了シーケンスへ入る。

### App

| App sequence | Event or state update | Meaning |
| --- | --- | --- |
| 1 | `PlayerBar.requestEndedIfAudioIsComplete()` | `timeupdate`, polling, `audio.ended` のいずれかから終端を検知する |
| 2 | `PlayerBar.requestEnded()` | 重複終了通知を抑止しつつ `onEnded` を呼ぶ |
| 3 | `useAppController.handleTrackEnded()` | 曲末尾の処理を開始する |
| 6 | Resolve sleep timer/repeat/queue/shuffle | アルバム末尾での停止、1曲リピート、次曲、全曲リピート、シャッフル次周を判断する |
| 7a | `seekTo(0)` and `setIsPlaying(true)` | 1曲リピートで同一曲を再開する |
| 7b | `setCurrentTrack(nextTrack)`, `resetPosition()`, development measure limit check, `setIsPlaying(true)` | 次曲を開始し、開発版では50万件以上の Performance API measure entries を消去する |
| 7c | Shuffle next-cycle queue, `setCurrentTrack(firstShuffledTrack)`, `setIsPlaying(true)` | シャッフル有効の全曲リピートで次周を開始する |
| 7d | `seekTo(0)` and keep `setIsPlaying(false)` | 次曲なし、全曲リピートなしで停止する |

## Play Button State Diagram

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle: No current track
  ReadyPaused: Current track selected\nisPlaying=false\nbutton=Play
  Playing: isPlaying=true\nbutton=Pause
  ResolvingNext: Resolve sleep timer, repeat mode, queue position, shuffle

  Idle --> ReadyPaused: Select track or load persisted track
  ReadyPaused --> Playing: User presses Play
  Playing --> ReadyPaused: User presses Pause
  Playing --> ResolvingNext: HTML audio or Web Audio reaches the end
  ResolvingNext --> Playing: Repeat one restarts same track
  ResolvingNext --> Playing: Next track exists
  ResolvingNext --> Playing: Repeat all wraps to first track
  ResolvingNext --> Playing: Repeat all + shuffle starts first shuffled track
  ResolvingNext --> ReadyPaused: Last track + repeat off, or album sleep timer
  ReadyPaused --> Idle: Clear library or no playable track
```

## Playback Button Inventory

UI上で再生を開始、または再生/一時停止を切り替える箇所は次の通り。

| Location | Component | Selector / class | Label source | Icon states | Action | State source |
| --- | --- | --- | --- | --- | --- | --- |
| Player transport primary button | `PlayerBar.tsx` | `.play-button.icon-button` | `player.play`, `player.pause`, `player.idle` | Play / Pause | Toggle current playback | `currentTrack`, `isPlaying` |
| Album card hover play button | `AlbumCard.tsx` | `.album-hover-play` | `album.playSelected`, `player.pause` | Play / Pause | Play this album without selecting it, or pause if this album is playing | album `isPlaying` from parent |
| Album list row play button | `AlbumBrowser.tsx` album table | `.album-table-play-button` | `album.playSelected`, `player.pause` | Play / Pause | Play this album, or pause if this album is playing | `isPlaying && album.id === playbackAlbumId` |
| Track list row play button in selected album panel | `App.tsx` selected album track list | `.track-play-button` | `player.play` + track title | Play only | Play selected track | Always starts target track |
| Global track table play button | `AlbumBrowser.tsx` track table | `.album-table-play-button` | `player.play` | Play only | Play target track from its album | Always starts target track |

非UIの再生入口として、Media Session とキーボードメディアキーも `play`, `pause`, `toggle-playback` を発火する。ただし画面上の再生ボタンではないため、このInventoryでは補助入口として扱う。

## Playback Button State Rules

| Button type | Disabled state | Shows Play | Shows Pause | Click while Play is shown | Click while Pause is shown |
| --- | --- | --- | --- | --- | --- |
| Player transport primary | No `currentTrack` | `currentTrack && !isPlaying` | `currentTrack && isPlaying` | `togglePlayback()` starts current track, or selected album if no current track | `togglePlayback()` pauses |
| Album card hover | None expected for playable album card | The album is not the active playing album | The album is the active playing album and app is playing | `playAlbum(album, { selectAlbum: false })` | `pausePlayback()` |
| Album table row | None expected for playable album row | The album is not the active playing album | The album is the active playing album and app is playing | `playAlbum(album)` | `pausePlayback()` |
| Selected album track row | None expected for playable track | Always | Never | `playTrack(track, selectedAlbum.id)` | Not applicable |
| Global track table row | None expected for playable track | Always | Never | `playTrack(track, album.id)` | Not applicable |

## All Playback Button State Diagram

```mermaid
stateDiagram-v2
  [*] --> NoCurrentTrack
  NoCurrentTrack: Player disabled or idle\nalbum/track entry points available
  CurrentPaused: currentTrack exists\nisPlaying=false
  CurrentPlaying: currentTrack exists\nisPlaying=true
  DifferentAlbumPlaying: another album is playing
  ThisAlbumPlaying: this album is playing
  TrackShortcutReady: track row play button\nalways shows Play

  NoCurrentTrack --> CurrentPlaying: Player Play with selected album\nor album/track Play
  CurrentPaused --> CurrentPlaying: Player Play
  CurrentPlaying --> CurrentPaused: Player Pause
  CurrentPlaying --> CurrentPlaying: Track shortcut Play\nswitches currentTrack and keeps playing
  CurrentPaused --> CurrentPlaying: Track shortcut Play\nswitches currentTrack and starts playing

  DifferentAlbumPlaying --> ThisAlbumPlaying: Album card/table Play\nswitches playback album
  DifferentAlbumPlaying --> CurrentPaused: Player Pause
  ThisAlbumPlaying --> CurrentPaused: Album card/table Pause
  ThisAlbumPlaying --> CurrentPlaying: Track shortcut Play\nmay switch track inside same album

  TrackShortcutReady --> CurrentPlaying: Click Play target track
```

## Button State Expectations During End-of-Track

曲末尾で次曲に進む場合は、次の再生元と一時停止ボタンを表示する。停止やタイマー完了時は再生ボタンを表示する。

| End state step | Player transport | Active album card | Active album table row | Track row buttons |
| --- | --- | --- | --- | --- |
| Current track playing | Pause | Pause for playback album | Pause for playback album | Play |
| Next track starts | Pause | Pause for playback album | Pause for playback album | Play |
| Last track stops with repeat off | Play | Play album | Play album | Play |

## Browser Remote Control Expectations

ブラウザ版は Tauri 本体と状態同期するために remote command を送るが、操作したブラウザ自身のUIも即時更新する必要がある。

| User action source | Command | Local expectation | Remote expectation |
| --- | --- | --- | --- |
| Browser shuffle button | `toggle-shuffle` | `isShuffle` と `playbackQueueTrackIds` を即時更新する | Backend の共有 state も部分更新し、Tauri 側へ `isShuffle` と `queueTrackIds` を送る |
| Browser `Alt+S` | `toggle-shuffle` | シャッフルボタンが即時 pressed になり、次曲順も更新される | 他ブラウザ端末も polling で同じ `isShuffle` / queue を受け取る |
| Browser repeat button | `cycle-repeat` with `repeatMode` | `repeatMode` が `off -> all -> one -> off` へ即時更新される | Backend の共有 state も指定 `repeatMode` へ部分更新する |
| Browser `Alt+R` | `cycle-repeat` with `repeatMode` | リピートボタン表示が即時 `Repeat all` / `Repeat one` へ変わる | 他ブラウザ端末も polling で同じ `repeatMode` を受け取る |

remote command 送信に成功しても失敗しても、操作元ブラウザのローカル状態更新を早期 return でスキップしてはいけない。シャッフルとリピートは端末間で共有するプレイヤー状態なので、local backend は command 受信時に保持中の `player_state` の該当フィールドを部分更新する。remote state polling は後続の同期として扱い、ユーザー操作の即時フィードバックを阻害しない。

```mermaid
sequenceDiagram
  participant User
  participant BrowserUI as Browser UI
  participant App
  participant Backend as Local backend
  participant Tauri as Tauri player

  User->>BrowserUI: Click Shuffle / Repeat or press Alt+S / Alt+R
  BrowserUI->>App: changeShuffle() or cycleRepeatMode()
  App->>Backend: sendRemoteCommand(..., next shared state payload)
  Backend->>Backend: patch shared player_state\nisShuffle / repeatMode / queueTrackIds
  App->>App: update local isShuffle / repeatMode immediately
  App->>BrowserUI: button state updates immediately
  BrowserUI->>Backend: other browser polls player state
  Backend-->>BrowserUI: shared shuffle/repeat state
  Backend-->>Tauri: command becomes available through polling
  Tauri->>Tauri: apply remote command
  Tauri->>Backend: publish updated player state
```

## Queue Popover Expectations

`PlayerBar` の `Queue / N tracks` または `キュー / N 曲` は件数表示であると同時にキュー一覧の表示トリガーとして扱う。

| Trigger | Expected state | Close behavior |
| --- | --- | --- |
| Hover over queue count | Queue popover becomes visible | Pointer leaves queue trigger/popover area |
| Tap/click queue count when closed | Queue popover becomes pinned open | Tap/click queue count again |
| Tap/click queue count when pinned open | Queue popover closes | N/A |
| Current track changes | Current row in queue popover updates | Popover visibility state is independent |
| Click a queue track | Play that occurrence | Popover visibility state is independent |
| Move or remove a queue track | Reorder or remove the selected occurrence | Popover visibility state is independent |

```mermaid
stateDiagram-v2
  [*] --> Hidden
  Hidden --> HoverOpen: Pointer enters queue count
  HoverOpen --> Hidden: Pointer leaves queue area
  Hidden --> PinnedOpen: Tap or click queue count
  HoverOpen --> PinnedOpen: Tap or click queue count
  PinnedOpen --> Hidden: Tap or click queue count again
  PinnedOpen --> PinnedOpen: Current track changes\nhighlight current queue row
```

## End Event Sequence Diagrams

### Browser `ended` First

```mermaid
sequenceDiagram
  participant Audio as Browser Audio
  participant PlayerBar
  participant App
  participant UI as Player UI

  Audio->>PlayerBar: ended
  PlayerBar->>PlayerBar: requestEnded()
  PlayerBar->>App: onEnded()
  App->>App: resolve sleep timer/repeat/queue/shuffle
  alt repeat one
    App->>PlayerBar: seekTo(0)
    App->>App: setIsPlaying(true)
    App->>UI: button=Pause
  else next track exists
    App->>App: setCurrentTrack(nextTrack)
    App->>PlayerBar: resetPosition()
    App->>App: setIsPlaying(true)
    App->>UI: button=Pause
  else repeat all and shuffle
    App->>App: shuffle next-cycle queue
    App->>App: setCurrentTrack(firstShuffledTrack)
    App->>PlayerBar: resetPosition()
    App->>App: setIsPlaying(true)
    App->>UI: button=Pause
  else no next track
    App->>PlayerBar: seekTo(0)
    App->>App: setIsPlaying(false)
    App->>UI: button=Play
  end
```

### `timeupdate` Reports Completion First

```mermaid
sequenceDiagram
  participant Audio as Browser Audio
  participant PlayerBar
  participant App
  participant UI as Player UI

  Audio->>PlayerBar: timeupdate
  PlayerBar->>PlayerBar: read currentTime and duration
  alt audio.ended or currentTime > duration
    PlayerBar->>PlayerBar: requestEnded()
    PlayerBar->>App: onEnded()
    App->>App: resolve sleep timer/repeat/queue/shuffle
    App->>UI: next track or paused state
  end
```

## Sequence Matrix

| Pattern | Trigger | Repeat | Queue position | Expected result | Regression coverage |
| --- | --- | --- | --- | --- | --- |
| A1 | Native `ended` event | off | middle | Next track starts | `advances to the next track on the audio ended event` |
| A2 | Native `ended` event | off | last | Playback stops and seek returns to 0 | `stops and seeks to zero when the last track ends with repeat off` |
| A3 | Native `ended` event | all | last | First queue track starts | `wraps to the first track when the last track ends with repeat all` |
| A4 | Native `ended` event | one | any | Same track restarts from 0 | `restarts the same track when it ends with repeat one` |
| B1 | `timeupdate` with `audio.ended` | off | middle | Next track starts | Existing end seek test partially covers |
| B2 | `timeupdate` at `currentTime > duration` | off | middle | Next track starts | `advances to the next track when audio time exceeds duration` |
| B3 | Repeated `timeupdate` after completion | off | middle | Only one next transition occurs | `keeps advancing after consecutive tracks reach the end` partially covers |
| C1 | Real-backend polling sees completion | off | middle | Next track starts | Needed with real backend/manual validation |
| C2 | Mock timer reaches duration | off | middle | Next track starts | Existing end seek test partially covers |
| D1 | User clicks Next | any except remote takeover | middle | Next track starts | Existing controls coverage |
| D2 | User clicks Previous after more than 3s | any | any | Same track seeks to 0 | Needed |
| D3 | User clicks Previous within first 3s | any | any | Previous queue track starts | Needed |
| E1 | Shuffle toggled while playing | off to on | any | Album playback reshuffles the album queue; playlist playback reshuffles only the playlist queue, with the current track first | Existing shuffle queue tests |
| E2 | Shuffle toggled while playing | on to off | any | Queue returns to its source album order or stored playlist order | Existing shuffle queue tests |
| E3 | Last track completes with shuffle and repeat all | on | last | Next-cycle queue is reshuffled, then first shuffled track starts | `reshuffles the next cycle when the last track ends with repeat all and shuffle` |
| F1 | Remote `next` command | any | middle | Next track starts through command path | Needed |
| F2 | Remote `seek` near end then completion | off | middle | Next track starts without local/remote loop | Needed |
| G1 | Browser shuffle button or `Alt+S` | any | any | Browser UI and queue update immediately, remote command is still sent | `toggles shuffle from the keyboard shortcut` |
| G2 | Browser repeat button or `Alt+R` | off/all/one | any | Browser UI updates immediately through repeat cycle, remote command is still sent | `cycles repeat from the keyboard shortcut` |
| H1 | Hover over queue count | any | any | Queue popover appears with current queue rows | `shows and toggles the player queue popover` |
| H2 | Tap/click queue count twice | any | any | Queue popover opens, then closes on second tap/click | `shows and toggles the player queue popover` |

## Current Risk Notes

- `PlayerBar.requestEndedIfAudioIsComplete()` treats `audio.ended` or `audio.currentTime > audio.duration` as completion.
- `hasRequestedEndedRef` prevents duplicate ended handling. It is reset by `resetPosition()`, which runs when `currentTrack` changes and is also called by next/previous/album playback paths.
- The risky interval is the transition between `requestEnded()` and the next `currentTrack` render. If another completion event fires before reset, it must be ignored; after the next track is active, completion must be allowed again.
- The most suspicious failure mode is a stale `hasRequestedEndedRef` after an end transition, because it would suppress the next track's later completion. The consecutive-end UI test protects this.
- Another suspicious failure mode is relying only on the native `ended` event. The new overflow-time UI test protects the explicit `currentTime > duration` path.
- Browser remote-control paths must not early-return before local optimistic updates. This was observed for shuffle and repeat controls, where remote command delivery worked but the operating browser did not update immediately.
- `applyRemotePlayerState()` must apply both `repeatMode` and `isShuffle`; otherwise one browser can publish the shared state but another browser will not reflect the shuffle button state.
- Queue popover rows should not use generic `listitem` roles if that collides with selected-album track-list tests or screen-reader navigation for the main track list.

## Recommended Next Tests

- Real-backend smoke test with a very short local audio file, because browser mocks cannot fully verify native audio event timing.
- Browser real-backend smoke test for shuffle/repeat local optimistic update without relying on mock mode.
- Remote command tests for `next`, `previous`, `seek`, `toggle-shuffle`, and `cycle-repeat` through the local backend queue.
