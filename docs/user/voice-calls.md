# Voice calls

You can talk to a thread's agent. The call joins the thread, so you can keep typing in it when you hang up.

## Who speaks and who pays

- **Codex threads** talk with their own voice. The agent you hear is the one doing the work, and the audio is billed to the Codex account.
- **Any other agent** (Claude, Cursor, OpenCode…) borrows OpenAI's realtime voice. You talk with the voice; each thing you ask it to do is sent to the thread's agent as a message from you, runs with your permissions, and shows up in the thread like one you typed. The voice tells you a result only after the agent finishes. The audio is billed to the OpenAI key saved in **Settings → Voice** on the environment that hosts the thread.

The phone button's tooltip, and the header during a call, say who speaks, who works and who pays.

## Call, mute, interrupt, hang up

1. Open the thread and click the phone button in its header. A Codex thread must have run at least once (send a message first if it is new).
2. Allow the microphone when the browser asks. The header shows **Connecting…**, then **In call**.
3. **Mute** turns your microphone off without ending the call. **Interrupt the reply** silences what the voice is saying; anything the agent started in the thread keeps running. To stop the agent's work, use **Stop** in the composer as usual.
4. While the agent works on something you asked for, the header shows it, and you can keep talking. If the agent needs your approval, the voice says so; approve or answer in the thread. The voice can't approve anything for you.
5. **Hang up** ends the call. Work you already asked for keeps running, and nothing is sent twice. If the connection drops, the header shows **Reconnecting…** and the call comes back on its own when the network does; after about 20 seconds without your device it ends.

A client holds one call at a time, and a thread takes one call at a time.

## What stays private

Audio goes straight between your device and the voice provider. T3 Code carries only the setup of the call and never stores its audio or a transcript, in the thread or in its logs. With OpenAI's voice, what you ask for is stored as your message in the thread, and OpenAI receives the agent's final reply to each task so it can tell you.

## Where calls work

Calls need a browser page served over HTTPS or from `localhost`, or the desktop app. Codex threads need a Codex account with voice access; other agents need an OpenAI key in **Settings → Voice**. The mobile apps don't offer calls yet. A [member](./remote-access.md#share-projects-with-other-people) needs the **editor** role in the project to call; a viewer sees **No access**. A member's call ends as soon as they lose access to the project, and any call ends when its thread is deleted.
