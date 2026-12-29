# Baby Monitor for Samsung TVs

Shows a [Thingino](https://thingino.com) camera live on Samsung Smart Hub TVs from before Tizen, and plays the sound only when it is louder than a level you choose. No root needed.

![Live picture with the sound panel](images/live.png)

- **Sound line:** quieter sound is muted. Louder sound plays, and goes on for 5 seconds after it drops below the line.
- **Panel:** sound of the last 5 to 60 minutes, bandwidth and frames per second. It moves to the top, the bottom or any corner.
- **Lost connection:** the last picture stays, dimmed, with its age. The app reconnects by itself.
- **Camera movement,** if the camera has motors.
- **TV remote or USB keyboard.**
- **Starts with the TV,** if you want.

| | |
|---|---|
| ![Small panel in a corner](images/corner.png) | ![Moving the camera](images/camera.png) |
| ![Lost connection](images/lost.png) | ![Camera address](images/address.png) |

## What you need

- **A Samsung TV with Smart Hub, without Tizen.** Made for 2014 models (H series); similar ones may work.
- **A Thingino camera** with H.264 video and AAC sound.
- **A computer** with Python 3.8 or newer in the same network, only to install or update.

## Install

> The sync in step 3 deletes all apps installed this way before, with their settings. Apps from Samsung's store stay.

1. **On the computer:** `python3 install.py`. It prints the server IP. If it asks for more rights, put `sudo` in front.
2. **On the TV:** in Smart Hub, sign in to the Samsung account as `develop`, with the password `000000` or none.
3. In **Apps**, hold OK on any app. Enter the server IP under **IP Setting**, then choose **Start User App Sync**.
4. Stop the script with Ctrl+C and open **Baby Monitor**.

## Set the camera address

1. On the camera's web page, open **Preview** and click the `ch0.mp4` link to copy its address, like `http://192.168.1.20:8080/ch0.mp4?token=...`
2. On the TV, press **Blue** (F4), enter the address, and choose **Test and save**. A USB keyboard makes this easier.

`ch0.mp4` is the camera's main, sharpest stream. If the video stutters, your Wi-Fi is too slow for it: use `ch1.mp4`, the smaller one.

With root SSH, you can also write the address from the computer. Open the app once first, because it creates the file, and open it again afterwards:

```bash
ssh root@192.168.1.30 'cat > /mtd_down/common/BabyMonitor/camera.txt' < address.txt
```

## Start with the TV

In Smart Hub's app settings, choose **Baby Monitor** under **Auto Ticker**. The app then opens whenever the TV turns on. Press Return to watch TV. To stop this, turn Auto Ticker off.

## Keys

| Remote | USB keyboard | |
|---|---|---|
| Up, Down | Up, Down | Move the sound line. At 0 the sound is always on |
| Left, Right | Left, Right | Move the panel |
| OK | Enter | Change the history length |
| Red, Info | F1 | Help |
| Green | F2 | Hide or show the panel |
| Yellow | F3 | Move the camera with the arrows |
| Blue | F4 | Camera address |
| Return, Exit | Esc | Back, or close |

Volume, Mute, Menu and Tools work as usual.

## Update

- **With root SSH:** this replaces only the app. The camera address, the settings and other apps stay.

  ```bash
  python3 install.py --ssh root@192.168.1.30
  ```

  It can't do the first installation: only the sync adds an app to the TV's list.
- **Without root:** install again with the sync, then set the camera address again.

Afterwards, unplug the TV for a minute, because it keeps opened apps in memory.

## Remove, fix

- **Remove:** in Apps, hold OK on Baby Monitor and choose **Delete**.
- **The app is missing after the sync:** the script prints a line for every request from the TV. No lines: check the server IP and the computer's firewall.
- **The TV refuses the app in the sync:** some European TVs reportedly don't accept apps that can start with the TV. In `app/config.xml`, change `<ticker>` from `y` to `n` and sync again. The app then can't start by itself.

## How it works

Plain ES5 without libraries, because the TV's browser engine is from 2013.

| File in `app/` | Does |
|---|---|
| `camera.js` | Reads the MP4 stream, silences quiet sound, corrects the timing, and keeps the delay short |
| `thread.js` | Runs `camera.js` in a background thread, or in the page if the TV has no threads |
| `aac-level.js`, `aac-tables.js` | Measure the loudness without decoding the sound |
| `player.js` | Hands the video to the TV's player through Media Source Extensions |
| `motor.js` | Moves the camera |
| `main.js`, `index.html` | Panel, keys and address page |

## Licence

[MIT](LICENSE), except `app/aac-tables.js`: its tables come from [FFmpeg](https://ffmpeg.org), under the [LGPL 2.1 or later](LICENSE.LGPL-2.1).
