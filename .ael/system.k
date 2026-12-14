import ael
import ael.impl
import ael.ref

# ---------------------------------------------------------------------------
# Components: one owner per subsystem whose boundaries we intend to keep.
# ---------------------------------------------------------------------------

ael.Component("server") {
    title = "T3 Code server"
    statement = "Node WebSocket server that wraps provider CLIs and agents, speaks the t3 wire protocol, and owns threads, projects, worktrees, checkpoints, and the database."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "serves the t3 protocol payloads" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
        ael.Use(ref.component("providers")) { purpose = "drives every coding agent through an adapter" }
        ael.Use(ref.component("remote_access")) { purpose = "reaches servers and hosts beyond the local network" }
        ael.Use(ref.component("secrets")) { purpose = "stores and resolves user secrets" }
        ael.Use(ref.component("source_control")) { purpose = "reads and updates change requests through host adapters" }
        ael.Use(ref.component("issue_trackers")) { purpose = "links threads to their issues" }
        ael.Use(ref.component("tooling")) { purpose = "reuses repository tooling at runtime" }
    ]
    description = "The only process that talks to providers, git, and the database. Every client reaches it over the t3 WebSocket layer, locally or through a tunnel."
    satisfies = [ref.requirement("bring_your_own_subscription")]
    forbids = [
        ael.Forbid(ref.component("web")) { reason = "The server runs headless; importing browser UI code would tie a local or remote server process to the web bundle." }
        ael.Forbid(ref.component("desktop")) { reason = "The desktop app bundles the server, not the other way around: a server that imported the Electron shell could not run standalone." }
        ael.Forbid(ref.component("mobile")) { reason = "Mobile is a client over the t3 protocol; a server import would make the server depend on a React Native runtime." }
        ael.Forbid(ref.component("mobile_nitro")) { reason = "Mobile is a client over the t3 protocol; a server import would make the server depend on a React Native runtime." }
    ]
}

ael.Component("web") {
    title = "Web app"
    statement = "React web client, served both from app.t3.codes and from a locally hosted server, talking to the server only over the t3 WebSocket layer."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "types its own protocol messages" }
        ael.Use(ref.component("client_runtime")) { purpose = "connection, state, and protocol glue shared with the other surfaces" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
        ael.Use(ref.component("source_control")) { purpose = "shows change-request state for each host" }
        ael.Use(ref.component("providers")) { purpose = "reads provider metadata for the settings UI" }
        ael.Use(ref.component("secrets")) { purpose = "renders secret-provider settings" }
    ]
    forbids = [
        ael.Forbid(ref.component("server")) { per = [ref.decision("client_logic_in_client_runtime")], reason = "Shared client behaviour lives in packages/client-runtime; the web app must not import server source." }
        ael.Forbid(ref.component("desktop")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("mobile")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
    ]
}

ael.Component("desktop") {
    title = "Desktop app"
    statement = "Electron shell that bundles the server runner, hosts local agents, and can act as the host server for remote clients."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "types its own protocol messages" }
        ael.Use(ref.component("client_runtime")) { purpose = "reuses the shared connection and state layer" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
        ael.Use(ref.component("remote_access")) { purpose = "reaches a server through ssh or tailscale" }
        ael.Use(ref.component("tooling")) { purpose = "reuses the compile-cache tooling" }
    ]
    forbids = [
        ael.Forbid(ref.component("web")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("mobile")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
    ]
}

ael.Component("mobile") {
    title = "Mobile app"
    statement = "React Native client for iOS and Android that connects to any T3 Code server to drive work remotely."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "types its own protocol messages" }
        ael.Use(ref.component("client_runtime")) { purpose = "connection, state, and protocol glue shared with the other surfaces" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
        ael.Use(ref.component("source_control")) { purpose = "shows change-request state for each host" }
        ael.Use(ref.component("tooling")) { purpose = "reuses the compile-cache tooling" }
    ]
    forbids = [
        ael.Forbid(ref.component("server")) { per = [ref.decision("client_logic_in_client_runtime")], reason = "The mobile app is a client over the t3 protocol; shared behaviour belongs in packages/client-runtime." }
        ael.Forbid(ref.component("web")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("desktop")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
    ]
}

ael.Component("mobile_nitro") {
    title = "Mobile app (Nitro)"
    statement = "Second React Native mobile client built on the Nitro UI stack, kept behaviour-compatible with the main mobile app."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "types its own protocol messages" }
        ael.Use(ref.component("client_runtime")) { purpose = "connection, state, and protocol glue shared with the other surfaces" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
        ael.Use(ref.component("source_control")) { purpose = "shows change-request state for each host" }
    ]
    forbids = [
        ael.Forbid(ref.component("server")) { per = [ref.decision("client_logic_in_client_runtime")], reason = "The mobile app is a client over the t3 protocol; shared behaviour belongs in packages/client-runtime." }
        ael.Forbid(ref.component("web")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("desktop")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
    ]
}

ael.Component("contracts") {
    title = "Wire contracts"
    statement = "Shared schemas for the t3 protocol and IPC payloads: types only, imported by the server and every client."
    description = "contracts is the one package both sides of the wire depend on, so it must stay free of runtime behaviour and of any app."
    forbids = [
        ael.Forbid(ref.component("server")) { reason = "The wire schema is the seam between server and clients; importing an app makes the schema unusable from the other side." }
        ael.Forbid(ref.component("web")) { reason = "The wire schema is the seam between server and clients; importing an app makes the schema unusable from the other side." }
        ael.Forbid(ref.component("desktop")) { reason = "The wire schema is the seam between server and clients; importing an app makes the schema unusable from the other side." }
        ael.Forbid(ref.component("mobile")) { reason = "The wire schema is the seam between server and clients; importing an app makes the schema unusable from the other side." }
    ]
}

ael.Component("shared") {
    title = "Shared utilities"
    statement = "Platform-neutral helpers and types used by the server and by client packages."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "speaks in the wire types the server and every client share" }
    ]
    description = "A leaf library: it depends only on the wire contracts, so nothing it reaches can pull an app or a provider runtime into every surface that imports it."
    forbids = [
        ael.Forbid(ref.component("server")) { reason = "A leaf library imported by every surface cannot depend on the server or it becomes server-only code." }
        ael.Forbid(ref.component("providers")) { reason = "Provider adapters are server-side; shared code must stay free of provider runtimes." }
    ]
}

ael.Component("client_runtime") {
    title = "Client runtime"
    statement = "Single implementation of client-side state, connection handling, and protocol glue shared by web, desktop, and both mobile apps."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "identifies protocol payloads for every surface" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
        ael.Use(ref.component("source_control")) { purpose = "renders host links and change-request state" }
        ael.Use(ref.component("issue_trackers")) { purpose = "renders issue links" }
        ael.Use(ref.component("providers")) { purpose = "lists the providers a server can run" }
        ael.Use(ref.component("secrets")) { purpose = "asks for a secret when a provider needs one" }
    ]
    description = "Where a client behaviour is implemented once for every surface; surfaces render it, they do not reimplement it."
    forbids = [
        ael.Forbid(ref.component("server")) { per = [ref.decision("client_logic_in_client_runtime")], reason = "A shared client package cannot import server source without dragging the server into every client bundle." }
        ael.Forbid(ref.component("web")) { reason = "It is imported by the surfaces; importing one back would create a cycle and make it surface-specific." }
        ael.Forbid(ref.component("desktop")) { reason = "It is imported by the surfaces; importing one back would create a cycle and make it surface-specific." }
        ael.Forbid(ref.component("mobile")) { reason = "It is imported by the surfaces; importing one back would create a cycle and make it surface-specific." }
        ael.Forbid(ref.component("mobile_nitro")) { reason = "It is imported by the surfaces; importing one back would create a cycle and make it surface-specific." }
    ]
}

ael.Component("providers") {
    title = "Provider adapters"
    statement = "Adapters for each coding agent and CLI (Codex, Claude Code, Cursor, Grok, OpenCode, Kiro, Pi, Muse, and the ACP family), plus the generated protocol clients they build on."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "identifies the messages an agent turn carries" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
    ]
    description = "Each adapter is driven by packages/provider-core and the server; adapters never import server or client code."
    forbids = [
        ael.Forbid(ref.component("server")) { per = [ref.decision("adapters_behind_provider_core")], reason = "Adapters are invoked by the server through a common core; importing the server would invert the dependency and make an adapter unusable elsewhere." }
        ael.Forbid(ref.component("web")) { reason = "A provider adapter runs in a Node process; importing client or browser code would break that process." }
        ael.Forbid(ref.component("mobile")) { reason = "A provider adapter runs in a Node process; importing client or mobile code would break that process." }
        ael.Forbid(ref.component("desktop")) { reason = "A provider adapter runs in a Node process; importing the Electron shell would break that process." }
    ]
}

ael.Component("source_control") {
    title = "Source-control integrations"
    statement = "Host adapters for GitHub, GitLab, Bitbucket, Azure DevOps, Forgejo, Gitea, TanStack Source, and Cursor Origin, behind a shared core."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "identifies review and change-request payloads" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
        ael.Use(ref.component("providers")) { purpose = "streams host command output through the provider core helper" }
    ]
    forbids = [
        ael.Forbid(ref.component("server")) { reason = "Hosts are reached through source-control-core; importing the server would invert the dependency." }
        ael.Forbid(ref.component("web")) { reason = "Host adapters run in the server process and must not depend on a client surface." }
    ]
}

ael.Component("secrets") {
    title = "Secret providers"
    statement = "Storage and retrieval of user secrets through OnePassword and the provider registry, behind a shared core."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "identifies secret payloads" }
        ael.Use(ref.component("providers")) { purpose = "stores secrets for provider instances" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
    ]
    forbids = [
        ael.Forbid(ref.component("web")) { reason = "Secrets must not be reachable from client code; the boundary is enforced by keeping the client surfaces out of this package." }
        ael.Forbid(ref.component("mobile")) { reason = "Secrets must not be reachable from client code; the boundary is enforced by keeping the client surfaces out of this package." }
        ael.Forbid(ref.component("desktop")) { reason = "Secrets must not be reachable from client code; the boundary is enforced by keeping the client surfaces out of this package." }
    ]
}

ael.Component("issue_trackers") {
    title = "Issue-tracker integrations"
    statement = "Linear and Jira adapters behind a shared core, so issues reach threads the same way regardless of the tracker."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "identifies issue payloads" }
        ael.Use(ref.component("source_control")) { purpose = "links issues to their host and change requests" }
    ]
    forbids = [
        ael.Forbid(ref.component("web")) { reason = "Trackers are reached from the server; importing a client surface would invert the dependency." }
    ]
}

ael.Component("remote_access") {
    title = "Remote access"
    statement = "SSH and Tailscale helpers that let a client reach a server that is not on the same network, used to power T3 Connect."
    uses = [
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
        ael.Use(ref.component("contracts")) { purpose = "identifies tunnel and endpoint payloads" }
    ]
    forbids = [
        ael.Forbid(ref.component("web")) { reason = "Reachability is negotiated in the server or shell process; a browser cannot use Node networking." }
    ]
}

ael.Component("native") {
    title = "Native modules"
    statement = "Rust crates used by the mobile apps and the desktop shell: speech, snapshots, terminal VT, browser secrets, and resource monitoring."
    forbids = [
        ael.Forbid(ref.component("server")) { reason = "Native crates are consumed by the apps through bindings; depending on the TypeScript server would invert the build order." }
    ]
}

ael.Component("sites") {
    title = "Public sites"
    statement = "Marketing and documentation sites published for the product."
    uses = [
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
    ]
}

ael.Component("infra") {
    title = "Infrastructure and packaging"
    statement = "Deployment units, CI workflows and their scripts, tunnels, and the packaging of the desktop and CLI artifacts."
    uses = [
        ael.Use(ref.component("client_runtime")) { purpose = "preview and release scripts reuse client helpers" }
        ael.Use(ref.component("contracts")) { purpose = "relay and release scripts read the wire types" }
        ael.Use(ref.component("shared")) { purpose = "relay and release scripts reuse platform helpers" }
    ]
}

ael.Component("tooling") {
    title = "Tooling"
    statement = "Repository tooling: lint plugins, patches, scenario scripts, skills, and evals that are not part of any shipped surface."
    uses = [
        ael.Use(ref.component("client_runtime")) { purpose = "scenarios drive a real client runtime" }
        ael.Use(ref.component("infra")) { purpose = "scenarios and evals use infra helpers" }
        ael.Use(ref.component("remote_access")) { purpose = "scenarios reach remote hosts" }
        ael.Use(ref.component("contracts")) { purpose = "scenario and eval scripts speak the real protocol" }
        ael.Use(ref.component("providers")) { purpose = "scenarios drive real provider adapters" }
        ael.Use(ref.component("server")) { purpose = "scenarios and evals run against a real server" }
        ael.Use(ref.component("shared")) { purpose = "reuses platform helpers" }
    ]
}

# ---------------------------------------------------------------------------
# Decisions: choices a future change would be tempted to undo.
# ---------------------------------------------------------------------------

ael.Decision("client_logic_in_client_runtime") {
    title = "Shared client behaviour lives in client-runtime"
    statement = "Web, desktop, and both mobile apps implement connection, state, and protocol behaviour once in packages/client-runtime and render it, rather than each owning a copy."
    rationale = "The product ships four client surfaces over one protocol; a behaviour implemented per surface drifts and the most common defect in this repository is a change that lands on one surface and misses the others."
    rejected_alternatives = {
        per_surface_implementations = "A copy per surface silently diverges: the surface that was not touched keeps the old behaviour and the bug is only found by a user."
    }
    governs = [ref.component("client_runtime"), ref.component("web"), ref.component("desktop"), ref.component("mobile"), ref.component("mobile_nitro")]
}

ael.Decision("adapters_behind_provider_core") {
    title = "Every agent goes through provider-core"
    statement = "Each coding agent is an adapter behind packages/provider-core and the ACP protocol layer; the server drives agents through that core instead of growing a path per provider."
    rationale = "Providers differ in their wire protocols and lifecycles, and the server would otherwise accumulate one special case per agent; the core keeps provider quirks inside the adapter and the server's contract stable."
    rejected_alternatives = {
        provider_specific_server_paths = "Each new agent would add a branch in the server, and provider-specific behaviour would leak into thread, turn, and checkpoint logic."
    }
    governs = [ref.component("providers"), ref.component("server")]
}

ael.Decision("single_origin_dev") {
    title = "Dev is single-origin"
    statement = "In development the web app is served from one origin and proxies /api, /ws, /oauth, and /.well-known; VITE_HTTP_URL and VITE_WS_URL are never set for dev."
    rationale = "An absolute URL baked into the bundle points at the developer's machine and silently breaks every remote browser, which is the failure mode most likely to be introduced by a well-meaning local fix."
    rejected_alternatives = {
        absolute_dev_urls = "Setting the URL variables bakes localhost into the bundle and breaks remote clients without any error at build time."
    }
    governs = [ref.component("web"), ref.component("server")]
}

ael.Decision("wire_schema_is_app_agnostic") {
    title = "The wire schema stays app-agnostic"
    statement = "packages/contracts describes the t3 protocol and IPC payloads without depending on any app or on runtime behaviour."
    rationale = "The schema is the only thing both sides of the protocol import; letting it depend on an app would make it usable from one side only."
    rejected_alternatives = {
        schema_in_server = "Defining payloads in the server forces every client to import server code to type its own messages."
    }
    governs = [ref.component("contracts")]
}

ael.Decision("board_delivery_converges_per_recipient") {
    title = "A board delivery converges per recipient"
    statement = "A post stores one delivery per mentioned participant in the same transaction as the post, and each delivery leaves pending for exactly one terminal state: notified, refused, held, woken or failed. Only a pending delivery is attempted again, and an attempt is keyed by the post and the recipient, so a retry, a resent post, or a restart that finds it pending all converge on a single wake for that recipient. Attempts run after the post's commit, off the post's path, and a store or wake failure on one recipient leaves that delivery pending or failed without stranding the other deliveries of the same post."
    rationale = "A mention is the work on the board: a post that promises a wake and leaves it pending is a message that silently never arrives, and the client cannot tell it apart from one that landed. Delivery is the only place where the durable record and the side effect (a thread wake or a bot run) can diverge, so repeating an attempt has to be free and a partial failure has to stay visible in the record instead of ending the fiber that delivers the rest."
    rejected_alternatives = {
        all_or_nothing_delivery = "Waking every recipient from one uninterruptible step makes one busy store or one removed thread cost the wakes of everyone else on the post, and leaves no row that says who is still owed one."
        retry_the_whole_post = "Re-running a post from its start re-sends the recipients that already landed unless each attempt is keyed by recipient, and it still cannot show which delivery is outstanding."
        in_memory_delivery_queue = "A queue that lives in the process loses every pending wake on restart, which is the one state the board already persists."
        delivery_worker_queue = "A separate worker would need its own durable queue and its own recovery path; the delivery rows are already that queue, and a restart or a resend can resume from them."
    }
    governs = [ref.component("server")]
}

# ---------------------------------------------------------------------------
# Constraints and requirements drawn from stated intent.
# ---------------------------------------------------------------------------

ael.Constraint("multi_surface_parity") {
    title = "One protocol, four client surfaces"
    statement = "A feature added to one client surface must be considered for web, desktop, and both mobile apps, all of which speak the same t3 protocol."
    category = "policy"
    scope = [ref.component("web"), ref.component("desktop"), ref.component("mobile"), ref.component("mobile_nitro"), ref.component("client_runtime")]
}

ael.Constraint("remote_ready") {
    title = "Remote-ready transport"
    statement = "The t3 WebSocket layer must keep working for a client that reaches the server over the local network, a tunnel, or T3 Connect, not only for one on the same host."
    category = "platform"
    scope = [ref.component("server"), ref.component("client_runtime")]
}

ael.Requirement("bring_your_own_subscription") {
    title = "Bring your own subscription"
    statement = "Users drive the coding agents they already pay for; the server wraps provider CLIs and agents instead of replacing their auth."
}

# ---------------------------------------------------------------------------
# Ownership.
# ---------------------------------------------------------------------------

impl.Bind(ref.component("server")) { owns = [impl.glob("apps/server/**")] }
impl.Bind(ref.component("web")) { owns = [impl.glob("apps/web/**")] }
impl.Bind(ref.component("desktop")) { owns = [impl.glob("apps/desktop/**")] }
impl.Bind(ref.component("mobile")) { owns = [impl.glob("apps/mobile/**")] }
impl.Bind(ref.component("mobile_nitro")) { owns = [impl.glob("apps/mobile-nitro/**")] }
impl.Bind(ref.component("contracts")) { owns = [impl.glob("packages/contracts/**")] }
impl.Bind(ref.component("shared")) { owns = [impl.glob("packages/shared/**")] }
impl.Bind(ref.component("client_runtime")) { owns = [impl.glob("packages/client-runtime/**")] }
impl.Bind(ref.component("providers")) {
    owns = [
        impl.glob("packages/provider-*/**")
        impl.glob("packages/effect-acp/**")
        impl.glob("packages/effect-codex-app-server/**")
    ]
}
impl.Bind(ref.component("source_control")) { owns = [impl.glob("packages/source-control-*/**")] }
impl.Bind(ref.component("secrets")) { owns = [impl.glob("packages/secret-provider-*/**")] }
impl.Bind(ref.component("issue_trackers")) { owns = [impl.glob("packages/issue-tracker-*/**")] }
impl.Bind(ref.component("remote_access")) {
    owns = [
        impl.glob("packages/ssh/**")
        impl.glob("packages/tailscale/**")
    ]
}
impl.Bind(ref.component("native")) { owns = [impl.glob("native/**")] }
impl.Bind(ref.component("sites")) {
    owns = [
        impl.glob("apps/marketing/**")
    ]
}
impl.Bind(ref.component("infra")) {
    owns = [
        impl.glob("infra/**")
        impl.glob(".github/scripts/**")
    ]
}
impl.Bind(ref.component("tooling")) {
    owns = [
        impl.glob("tooling/**")
        impl.glob("scripts/**")
        impl.glob("oxlint-plugin-t3code/**")
        impl.glob("evals/**")
    ]
}
