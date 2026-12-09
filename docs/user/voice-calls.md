# Voice calls

In a thread that runs on Codex you can talk to the agent. The call uses the thread's conversation, so the agent knows what the thread is about, and you can keep typing in the thread when you hang up.

## Call, mute, interrupt, hang up

1. Open a Codex thread that has already run at least once (send a message first if it is new) and click the phone button in the thread's header.
2. Allow the microphone when the browser asks. The header shows **Connecting…**, then **In call**.
3. **Mute** turns your microphone off without ending the call. **Interrupt the reply** silences what the agent is saying; anything the agent started in the thread keeps running. To stop the agent's work, use **Stop** in the composer as usual.
4. **Hang up** ends the call. If the connection drops, the header shows **Reconnecting…** and the call comes back on its own when the network does; after about 20 seconds without your device it ends.

A client holds one call at a time, and a thread takes one call at a time.

## What stays private

Audio goes straight between your device and the provider. T3 Code carries only the setup of the call and never stores its audio or a transcript, in the thread or in its logs.

## Where calls work

Calls need a browser page served over HTTPS or from `localhost`, the desktop app, and a Codex account with voice access. The mobile apps don't offer calls yet. A [member](./remote-access.md#share-projects-with-other-people) needs the **editor** role in the project to call; a viewer sees **No access**. A member's call ends as soon as they lose access to the project.
