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
        ael.Use(ref.component("mobile_native")) { purpose = "loads the shared Pierre file-icon sprite" }
        ael.Use(ref.component("secrets")) { purpose = "renders secret-provider settings" }
    ]
    forbids = [
        ael.Forbid(ref.component("server")) { per = [ref.decision("client_logic_in_client_runtime")], reason = "Shared client behaviour lives in packages/client-runtime; the web app must not import server source." }
        ael.Forbid(ref.component("desktop")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("mobile")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("mobile_nitro")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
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
        ael.Use(ref.component("native")) { purpose = "reads macOS display notch geometry from the independent mac-notch helper" }
    ]
    forbids = [
        ael.Forbid(ref.component("web")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("mobile")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("mobile_nitro")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
    ]
}

ael.Component("mobile") {
    title = "Mobile app"
    statement = "React Native client for iOS and Android that connects to any T3 Code server to drive work remotely."
    description = "Imports and runtime bundling of mobile_nitro are forbidden; shared native and build inputs come from packages/mobile-native (component mobile_native)."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "types its own protocol messages" }
        ael.Use(ref.component("client_runtime")) { purpose = "connection, state, and protocol glue shared with the other surfaces" }
        ael.Use(ref.component("mobile_native")) { purpose = "shared native modules, icon artwork, and build data" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
        ael.Use(ref.component("source_control")) { purpose = "shows change-request state for each host" }
        ael.Use(ref.component("tooling")) { purpose = "reuses the compile-cache tooling" }
    ]
    forbids = [
        ael.Forbid(ref.component("server")) { per = [ref.decision("client_logic_in_client_runtime")], reason = "The mobile app is a client over the t3 protocol; shared behaviour belongs in packages/client-runtime." }
        ael.Forbid(ref.component("web")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("desktop")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("mobile_nitro")) { reason = "Surfaces share code through packages/client-runtime and packages/mobile-native, never by importing or bundling another surface." }
    ]
}

ael.Component("mobile_nitro") {
    title = "Mobile app (Nitro)"
    statement = "Second React Native mobile client built on the Nitro UI stack, kept behaviour-compatible with the main mobile app."
    description = "Imports and runtime bundling of mobile are forbidden; shared native and build inputs come from packages/mobile-native (component mobile_native)."
    uses = [
        ael.Use(ref.component("contracts")) { purpose = "types its own protocol messages" }
        ael.Use(ref.component("client_runtime")) { purpose = "connection, state, and protocol glue shared with the other surfaces" }
        ael.Use(ref.component("mobile_native")) { purpose = "shared native modules, icon artwork, and build data" }
        ael.Use(ref.component("shared")) { purpose = "platform-neutral helpers" }
        ael.Use(ref.component("source_control")) { purpose = "shows change-request state for each host" }
    ]
    forbids = [
        ael.Forbid(ref.component("server")) { per = [ref.decision("client_logic_in_client_runtime")], reason = "The mobile app is a client over the t3 protocol; shared behaviour belongs in packages/client-runtime." }
        ael.Forbid(ref.component("web")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("desktop")) { reason = "Surfaces share code through packages/client-runtime, never by importing another surface." }
        ael.Forbid(ref.component("mobile")) { reason = "Surfaces share code through packages/client-runtime and packages/mobile-native, never by importing or bundling another surface." }
    ]
}

ael.Component("mobile_native") {
    title = "Shared mobile native inputs"
    statement = "Shared native modules, build data, and icon artwork used by both mobile clients from packages/mobile-native."
    description = "Owned by neither mobile app: it is a leaf shared with mobile and mobile_nitro, and it never depends on an app, the server, or a desktop surface."
    uses = [
        ael.Use(ref.component("source_control")) { purpose = "renders source-control link icons from the shared source-control definitions" }
    ]
    forbids = [
        ael.Forbid(ref.component("server")) { reason = "Shared mobile inputs are build-time data and native sources; the server must not be pulled into mobile builds through them." }
        ael.Forbid(ref.component("mobile")) { reason = "Both mobile apps consume this package; importing one of them would invert the dependency." }
        ael.Forbid(ref.component("mobile_nitro")) { reason = "Both mobile apps consume this package; importing one of them would invert the dependency." }
        ael.Forbid(ref.component("web")) { reason = "Shared mobile inputs must stay usable without the web app." }
        ael.Forbid(ref.component("desktop")) { reason = "Shared mobile inputs must stay usable without the desktop shell." }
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
        ael.Forbid(ref.component("mobile_nitro")) { reason = "The wire schema is the seam between server and clients; importing an app makes the schema unusable from the other side." }
        ael.Forbid(ref.component("client_runtime")) { reason = "The wire schema is the seam between server and clients; contracts must stay free of runtime behaviour and of any client package." }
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
    statement = "Native helper binaries and Rust crates used by the mobile apps and the desktop shell: speech, macOS notch geometry, snapshots, terminal VT, browser secrets, and resource monitoring."
    forbids = [
        ael.Forbid(ref.component("server")) { reason = "Native helpers and crates are consumed by the apps through bindings or private stdio; depending on the TypeScript server would invert the build order." }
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
    description = "Deliberately unbound: assets/** are generated icon exports regenerated by icons:export, and third-party-licenses/** are versioned SPDX snapshots; both are build data, not R4Code architecture."
    uses = [
        ael.Use(ref.component("client_runtime")) { purpose = "preview and release scripts reuse client helpers" }
        ael.Use(ref.component("contracts")) { purpose = "relay and release scripts read the wire types" }
        ael.Use(ref.component("shared")) { purpose = "relay and release scripts reuse platform helpers" }
    ]
}

ael.Component("tooling") {
    title = "Tooling"
    statement = "Repository tooling: lint plugins, scenario scripts, skills, evals, and developer configuration that are not part of any shipped surface."
    description = "Deliberately unbound: patches/** are third-party package diffs whose names carry package versions, docs/** is documentation prose, .claude/** is a symlink to the agent harness skills, and .vscode/tsdk/** is a generated editor SDK shim; none is R4Code architecture."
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

ael.Config(ref.component("server"), "rehearsal") {
    title = "Rehearsal mode"
    statement = "Selects whether the server boots normally or in deny-by-default rehearsal mode, which suppresses external effects, confines writes and network access at the OS level to state directories inside the server home, keeps repositories inside the home read-only to the sandboxed child, and reports the mode over MCP."
    description = "Set only by the serve --rehearsal startup flag (r4code#65). The default is off; no environment variable, settings field, UI control, RPC, or MCP call turns it on, and the value is immutable for the process lifetime. An absent or unknown flag reads as off. When on, serve re-executes the server as a child under a verified OS sandbox and the Node permission model plus preload guard before any server side effect starts. Rehearsal is Linux-only and requires bubblewrap: the supervisor builds an allowlisted mount set (read-only system /usr, /bin, /lib, and /lib64 plus selected /etc files; the rehearsal home; read-only node executable, preload, and workspace or entry script needed to run; fresh tmpfs over /tmp, /run, and /var/tmp; read-only /dev and /proc; writable binds only <home>/userdata and <home>/tmp) with --unshare-all, --die-with-parent, --cap-drop ALL, and --new-session, never mounting the host root. macOS and other platforms fail closed with a clear unsupported error to run rehearsal on Linux; no sandbox-exec profile ships. The supervisor allowlists the child environment (locale and terminal basics, PATH=/usr/bin:/bin, HOME and R4CODE_HOME set to the home, TMPDIR set to its tmp) and strips DBUS_SESSION_BUS_ADDRESS, SSH_AUTH_SOCK, cloud credentials, tokens, T3CODE_* settings, and every NODE_* variable. Before serving, the supervisor creates an abstract Unix HTTP listener and a connected control socket pair and passes them to the child as inherited file descriptors 3 and 4, then proxies the configured host:port TCP to the abstract listener; it never resolves a socket path in child-writable state. A startup OS probe must fail to write outside the home, fail to connect to an outside TCP listener, and fail to connect to a supervisor-created host Unix socket outside the home, while still writing inside userdata/tmp and listening on an abstract Unix socket; missing bubblewrap or a failed or timed-out probe fails closed. The child writes only in <home>/userdata and <home>/tmp, has no route to the host network namespace, listens only on inherited fd 3, reaches the supervisor only over inherited fd 4 through the typed read-only git IPC, and the server verifies its effective grants, no NODE_* variable present at all, exact process.execArgv, the linux-bwrap OS sandbox marker and inherited fd env values, and the preload sentinel before any layer, refusing runtimes older than Node 25 with a clear error."
    set_at = "boot"
    values = ["off", "on"]
    default = "off"
}

# ---------------------------------------------------------------------------
# Ownership.
# ---------------------------------------------------------------------------

impl.Bind(ref.component("server")) { owns = [impl.glob("apps/server/**")] }
impl.Bind(ref.component("web")) { owns = [impl.glob("apps/web/**")] }
impl.Bind(ref.component("desktop")) { owns = [impl.glob("apps/desktop/**")] }
impl.Bind(ref.component("mobile")) { owns = [impl.glob("apps/mobile/**")] }
impl.Bind(ref.component("mobile_nitro")) { owns = [impl.glob("apps/mobile-nitro/**")] }
impl.Bind(ref.component("mobile_native")) { owns = [impl.glob("packages/mobile-native/**")] }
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
impl.Bind(ref.component("native")) {
    owns = [impl.glob("native/**")]
    code = [
        impl.file(".cargo/config.toml", purpose = "Configures Cargo for the native Rust crates.")
    ]
}
impl.Bind(ref.component("sites")) {
    owns = [
        impl.glob("apps/marketing/**")
    ]
    code = [
        impl.file("apps/docs/.gitignore", purpose = "Marks the local build output of the Blume documentation site as ignored.")
        impl.file("apps/docs/blume.config.ts", purpose = "Configures the Blume documentation site in apps/docs.")
        impl.file("apps/docs/package.json", purpose = "Declares the apps/docs documentation site package and its scripts.")
        impl.file("apps/docs/public/apple-touch-icon.png", purpose = "Serves the documentation site touch icon from apps/docs.")
        impl.file("apps/docs/public/favicon.ico", purpose = "Serves the documentation site favicon from apps/docs.")
        impl.file("apps/docs/public/logo.svg", purpose = "Serves the documentation site logo from apps/docs.")
        impl.file("apps/docs/theme.css", purpose = "Styles the Blume documentation site in apps/docs.")
    ]
}
impl.Bind(ref.component("infra")) {
    owns = [
        impl.glob("infra/**")
        impl.glob(".github/scripts/**")
    ]
    code = [
        impl.file("packaging/aur/.gitignore", purpose = "Ignores local AUR packaging build output.")
        impl.file("packaging/aur/README.md", purpose = "Documents the AUR packaging under packaging/aur.")
        impl.file("packaging/aur/scripts/release.sh", purpose = "Publishes the AUR packages from packaging/aur.")
        impl.file("packaging/aur/t3code-bin/PKGBUILD", purpose = "Builds the stable AUR package for the CLI.")
        impl.file("packaging/aur/t3code-nightly-bin/PKGBUILD", purpose = "Builds the nightly AUR package for the CLI.")
        impl.file(".github/workflows/ael.yml", purpose = "Defines the ael.yml GitHub Actions workflow.")
        impl.file(".github/workflows/agent-context-budget.yml", purpose = "Defines the agent-context-budget.yml GitHub Actions workflow.")
        impl.file(".github/workflows/agent-review.yml", purpose = "Defines the agent-review.yml GitHub Actions workflow.")
        impl.file(".github/workflows/ci.yml", purpose = "Defines the ci.yml GitHub Actions workflow.")
        impl.file(".github/workflows/claude-review.yml", purpose = "Defines the claude-review.yml GitHub Actions workflow.")
        impl.file(".github/workflows/deploy-relay.yml", purpose = "Defines the deploy-relay.yml GitHub Actions workflow.")
        impl.file(".github/workflows/desktop-macos-preview-publish.yml", purpose = "Defines the desktop-macos-preview-publish.yml GitHub Actions workflow.")
        impl.file(".github/workflows/desktop-macos-preview.yml", purpose = "Defines the desktop-macos-preview.yml GitHub Actions workflow.")
        impl.file(".github/workflows/gemini-review.yml", purpose = "Defines the gemini-review.yml GitHub Actions workflow.")
        impl.file(".github/workflows/issue-labels.yml", purpose = "Defines the issue-labels.yml GitHub Actions workflow.")
        impl.file(".github/workflows/issue-vouch.yml", purpose = "Defines the issue-vouch.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-android-apk.yml", purpose = "Defines the mobile-android-apk.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-dev-client.yml", purpose = "Defines the mobile-dev-client.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-eas-preview-build.yml", purpose = "Defines the mobile-eas-preview-build.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-eas-preview-fork.yml", purpose = "Defines the mobile-eas-preview-fork.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-eas-preview.yml", purpose = "Defines the mobile-eas-preview.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-eas-production-build.yml", purpose = "Defines the mobile-eas-production-build.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-eas-production.yml", purpose = "Defines the mobile-eas-production.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-fingerprint-check.yml", purpose = "Defines the mobile-fingerprint-check.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-fingerprint-label.yml", purpose = "Defines the mobile-fingerprint-label.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-nitro-cd.yml", purpose = "Defines the mobile-nitro-cd.yml GitHub Actions workflow.")
        impl.file(".github/workflows/mobile-showcase-screenshots.yml", purpose = "Defines the mobile-showcase-screenshots.yml GitHub Actions workflow.")
        impl.file(".github/workflows/pr-limits.yml", purpose = "Defines the pr-limits.yml GitHub Actions workflow.")
        impl.file(".github/workflows/pr-size.yml", purpose = "Defines the pr-size.yml GitHub Actions workflow.")
        impl.file(".github/workflows/pr-vouch.yml", purpose = "Defines the pr-vouch.yml GitHub Actions workflow.")
        impl.file(".github/workflows/publish-aur.yml", purpose = "Defines the publish-aur.yml GitHub Actions workflow.")
        impl.file(".github/workflows/relay-preview-cleanup.yml", purpose = "Defines the relay-preview-cleanup.yml GitHub Actions workflow.")
        impl.file(".github/workflows/relay-preview.yml", purpose = "Defines the relay-preview.yml GitHub Actions workflow.")
        impl.file(".github/workflows/release-desktop.yml", purpose = "Defines the release-desktop.yml GitHub Actions workflow.")
        impl.file(".github/workflows/release.yml", purpose = "Defines the release.yml GitHub Actions workflow.")
        impl.file(".github/workflows/stale-needs-more-info.yml", purpose = "Defines the stale-needs-more-info.yml GitHub Actions workflow.")
        impl.file(".github/workflows/thread-transfer-report.yml", purpose = "Defines the thread-transfer-report.yml GitHub Actions workflow.")
        impl.file(".github/workflows/web-preview.yml", purpose = "Defines the web-preview.yml GitHub Actions workflow.")
        impl.file(".github/workflows/windows-tests.yml", purpose = "Defines the windows-tests.yml GitHub Actions workflow.")
    ]
}
impl.Bind(ref.component("tooling")) {
    owns = [
        impl.glob("tooling/**")
        impl.glob("scripts/**")
        impl.glob("oxlint-plugin-t3code/**")
        impl.glob("evals/**")
    ]
    code = [
        impl.file("skills/t3-workflows/SKILL.md", purpose = "Describes the t3-workflows skill shipped with the repository.")
        impl.file(".devcontainer/devcontainer.json", purpose = "Configures the repository dev container.")
        impl.file(".devcontainer/on-create.sh", purpose = "Installs dependencies when a dev container is created.")
        impl.file(".devcontainer/update-content.sh", purpose = "Refreshes a dev container when its content changes.")
        impl.file(".vite-hooks/pre-commit", purpose = "Runs the repository pre-commit hook through Vite+.")
        impl.file(".vscode/extensions.json", purpose = "Recommends editor extensions for this repository.")
        impl.file(".vscode/settings.json", purpose = "Sets shared editor settings for this repository.")
        impl.file(".cursor/.gitignore", purpose = "Ignores local Cursor state in this repository.")
        impl.file(".cursor/rules/cursor-cloud.mdc", purpose = "Documents the Cursor Cloud environment caveats for agents.")
        impl.file(".macroscope/approvability.md", purpose = "Defines Macroscope review approvability guidance for this repository.")
        impl.file(".macroscope/ignore.md", purpose = "Defines Macroscope ignore guidance for this repository.")
        impl.file(".macroscope/check-run-agents/effect-service-conventions.md", purpose = "Documents Macroscope effect-service review conventions.")
        impl.file(".macroscope/check-run-agents/test-signal.md", purpose = "Documents Macroscope test-signal review conventions.")
        impl.file(".macroscope/check-run-agents/ui-consistency.md", purpose = "Documents Macroscope UI-consistency review conventions.")
    ]
}

# ---------------------------------------------------------------------------
# Interfaces: contracts crossed by the server, its persistence, and MCP clients.
# ---------------------------------------------------------------------------

ael.Interface("t3_wire_protocol") {
    title = "T3 wire protocol"
    statement = "Carries authenticated WebSocket RPC commands, subscriptions, and thread projections between the server and every client surface."
    mechanism = "wire"
    compatibility = "Additive inside the monorepo: new fields are optional when an older server omits them, and existing clients keep decoding payloads they already know."
    delivery = "Reconnectable per-thread and per-project streams with cursors; an acknowledgement means the command's events committed, not that its effects finished."
    description = "Payload schemas live in packages/contracts and both sides import them. Every RPC declares its required scope in clientRpcPermissions and then passes project-member rules on member sessions; subscriptions deliver only the state a client needs. server.reportClientActivity also carries an optional notchAccessibility report (schema in packages/contracts/src/notchAccessibility.ts, imported by ClientActivityReportInput) that the server keeps in memory only and never persists. The owner-only workflows.hooks and workflows.rotateHook RPCs list and rotate workflow hook bearer paths under access:write, are refused to member sessions by the member RPC default-deny rule, and return paths only to the owner; WorkflowHook keeps its workflow, name, and path fields (r4code#24, #33, #34, #35, #40, #41, #45, #73, #81). server.reportClientActivity also carries an optional notchDisplay preference and the last applied subscribeNotchDisplay revision token (<boot id>:<counter>) so an owner or member can read the in-memory display state and change only devices reported by its own identity while the desktop applies the update live; subscribeNotchDisplay is an orchestration read-scoped subscription with the member environment rule and filters updates to the session's own attribution for owner and member sessions (r4code#81 v7, v8). server.reportClientActivity also carries optional notchSettings (the per-device enabled, surface, silent, and expiryMinutes values) and notchSettingsRevision fields, and subscribeNotchSettings is an orchestration read-scoped subscription with the member environment rule that emits the client's pending desired settings and then live updates with a boot-scoped revision token, filtered to the session's own attribution for owner and member sessions (r4code#117)."
}

ael.Interface("mcp_tool_surface") {
    title = "MCP tool surface"
    statement = "Exposes thread, board, project, bot, workflow, and environment tools to agent sessions and outside MCP clients under per-tool access declarations, including read-only server rehearsal status."
    mechanism = "api"
    compatibility = "Every tool declares its access level statically and tools added without a declaration are refused; a tool whose declaration writes a thread, the board, or project bots also declares that it writes there, and one declared without that stamping requirement is refused just as a tool without an access declaration is. Every such call is stamped at the MCP dispatch edge with the calling run's member provenance or the unattributable marker, so a tool added later cannot bypass provenance by omitting a stamp. Every MCP tool that writes project bots, present or future, is owner-only and refuses member, unattributable, linked (including a call forwarded from a peer), and bot-run callers. Outside clients reach only the runtime-mode ceiling their approval allows."
    delivery = "MCP over HTTP at /mcp for OAuth clients and in-process session credentials for agent threads; arguments and results are schema-checked before dispatch."
    preserves = [ref.invariant("shared_project_agent_is_confined")]
    description = "McpToolAccess checks each declaration and thread scope, outside clients get only the runtime-mode tools their approval allows, and shared projects and bot runs confine calls to their project and credentials. Every MCP write into a thread, the board, or project bots is stamped at the dispatch edge with the calling run's member stamp (owner absence for a run the owner started, and the owner for a threadless owner-approved client), or with the reserved unattributable marker when a thread call's run cannot be read; a write tool without the stamping declaration is refused at construction (r4code#13, #24, #34, #40, #49, #83). The project-bot tools list bots and runs for project readers and create, edit, or change a bot's status only for an owner-attributed full-access caller, matching the owner-only UI RPCs. The t3_workflow actions hooks and rotate_hook use the shared workflowCaller predicate as workflow resume and signal (r4code#72), accepting only kind owner (an unlinked, sender-thread-free threadless client) under the tool's full-access/default declaration (a full-access client or a full-access/default calling thread); member, unattributable, absent, linked (including peer-forwarded and sender-thread), bot-run, and agent-thread callers are refused before reading a path or changing a token, and owner is never derived from McpWriteProvenance or the write stamp alone (r4code#73). The read-only t3_environment_read result includes a required rehearsal boolean, true only when the server booted with serve --rehearsal, under the same environment-scoped read permission as its other fields; no MCP tool or RPC activates or leaves rehearsal, and no UI action exists for it (r4code#65). The notch display tools expose the same per-device setting and values as Settings: t3_notch_display_read follows the owner/member scope of t3_notch_accessibility_read, while t3_notch_display_set is an identity-scoped write through McpToolAccess.writes that lets the owner change only owner-reported devices and an existing member change only their own, refusing read-only, cross-user, ambiguous clientId, linked, peer-forwarded, unattributable, bot-run, invalid, missing, and unknown-client calls and pushing the update live to the desktop (r4code#81 v7, v8). The notch decision settings tools expose the same existing per-device Settings rows: t3_notch_settings_read follows the same owner/member provenance, while t3_notch_settings_set is an identity-scoped write through McpToolAccess.writes that accepts a non-empty partial patch of enabled, surface, silent, and expiryMinutes validated by the same contracts as Settings, lets the owner change only owner-reported devices and an existing member change only their own, refuses read-only, cross-user, ambiguous clientId, unknown-client, missing-own-device, empty-patch, invalid, linked, peer-forwarded, unattributable, removed-member, and bot-run calls, and pushes the merged settings live to the desktop (r4code#117)."
}

ael.Interface("sqlite_persisted_schema") {
    title = "Persisted SQLite schema"
    statement = "Stores server events, projections, receipts, boards, bots, and workflow waits in one SQLite database migrated forward by number."
    mechanism = "format"
    compatibility = "Forward-only numbered migrations; an upgrade preserves projections, retained events stay decodable, and a previous database is verified on an isolated copy before release."
    description = "Migration 133 adds project_board_posts and project_board_deliveries, 135 adds workflow_answer_receipts, 136 adds project_bots, project_bot_runs, and project_bot_events, 137 adds workflow_runs.requested_by_member_id and workflow_runs.owner_sealed, 138 adds scheduled_tasks.requested_by_member_id and scheduled_tasks.owner_sealed, and 139 adds workflow_runs.resumed_by_member_id and workflow_waits.sender_json (r4code#34, #35, #40, #49, #72). Rows written before migrations 137 and 138 are unsealed legacy rows: in a shared project they are not taken as owner work, and the owner must re-enable or edit a legacy scheduled task or explicitly resume a legacy workflow run to seal it as the owner's; in a single-member project they still run as the owner's. A row written before migration 139 has no resume actor or wait sender: absence there means an automatic, internal, or older action and never an owner attestation. workflow_runs.resumed_by_member_id stores the member that last resumed the run and records only members: each resume sets it to the member its caller acts for, overwriting any previous value, while an owner or internal resume sets it null. workflow_waits.sender_json stores the signal sender, including the member its caller acted for when one did, and leaves the member null for the owner or an internal call. The bounded event log is not replayed to rebuild every projection, so stored rows and retained events must remain decodable. Table workflow_hooks from migration 110 stays the source of truth for workflow hook bearer tokens; rotation updates its token rows in place without a new migration, and retired tokens are never retained (r4code#73). Migration 140 creates workflow_channels, keyed by (workflow, channel), storing either the single project the channel is bound to or a conflict_json listing the projects an existing channel already spanned, with created_at and a CHECK that exactly one of project_id and conflict_json is present; it backfills single-project bindings only from existing waits whose run has a subject project and never binds member channel mail, without deleting waits or mail, and records multi-project channels as conflicts instead of rewriting or dropping them (r4code#116)."
}

# ---------------------------------------------------------------------------
# Decisions: server-side contracts, bots, workflow answers, voice, and provenance.
# ---------------------------------------------------------------------------

ael.Decision("board_separates_publish_from_wake") {
    title = "Board separates publishing from waking"
    statement = "A project board stores each post once and wakes only the mentioned agent threads after the post commits."
    description = "Introduced by r4code#7 and implemented in PR #34, with native bots added in r4code#13 and PR #40. Participant ids are owner, member:<id>, thread:<id>, and bot:<id>. People are notified while agent and bot recipients get a persisted delivery status; agent chains stop waking at three hops, and a bot post wakes bots but never agent threads. Delivery convergence stays governed by board_delivery_converges_per_recipient."
    rationale = "A post is a message for people and agents even when no run starts, while a wake is work owed once to a recipient; separating the stored board from thread execution lets people read and mention without running anything and keeps project membership distinct from access to a private thread."
    rejected_alternatives = {
        derive_board_from_threads = "Threads only show activity, lose human messages that start no run, and confuse project membership with access to a private conversation (docs/r4code/plan.md)."
        fan_out_without_deliveries = "Waking directly from the request path loses wakes when a client disconnects or the wake fails, and leaves no per-recipient row to retry or show."
        unbounded_agent_replies = "Two agents mentioning each other would wake each other forever; the three-hop cap records the mention as held instead."
    }
    governs = [ref.component("server"), ref.component("web"), ref.component("contracts"), ref.component("client_runtime")]
}

ael.Decision("project_bots_are_confined_principals") {
    title = "Project bots are confined principals"
    statement = "A native project bot runs only in its project, acts for whoever mentioned it, and gets only its declared tools and credentials."
    description = "Introduced by r4code#13 and implemented in PR #40 with migration 136, extended by r4code#49. Bots are native R4Code principals, not a proxy to an external provider. A mention queues a run only while the mentioner can still run the project; each run owns a thread confined to the project even when the project is unshared, loads only the MCP servers its own tool switches turn on (541b8e559c in PR #40), and resolves only the host credential names its bot declares. The bot editor offers the project's effective MCP servers (global settings merged with project overrides, including servers defined only in the project) alongside the global list, while default-deny still leaves the run with only the switches the bot turned on. Its MCP tools cannot start or message other threads, tasks, workflows, or pull-request watches, and a bot's board post wakes other bots but never an agent thread."
    rationale = "A mention must never raise the mentioner's access or let a bot's tool call escape its project; default-denying MCP servers and host credentials keeps stored secrets and OAuth grants the editor did not tick out of its session, and tool confinement keeps runs inside the archive and project limits the bot exposes."
    rejected_alternatives = {
        external_bot_proxy = "Importing a hosted bot provider keeps identity and history outside R4Code and bypasses project roles, mention provenance, and archive limits; G1/D1 found no viable proxy and bots stay native (docs/r4code/proxy-grok-bot.md, docs/r4code/proxy-dots.md)."
        inherit_project_mcp_servers = "A bot inheriting every project MCP server reached stored secrets or OAuth grants its editor never ticked; PR #40 switched to default-deny with explicit bot overrides."
        global_only_mcp_picker = "A bot editor that lists only global MCP servers leaves a server defined only in project overrides untickable; with default-deny that server is unreachable for bots (RAM-39)."
        mention_raises_access = "Taking permissions from the bot instead of the mentioner would let a member wake work beyond their own role."
    }
    governs = [ref.component("server"), ref.component("contracts"), ref.component("web"), ref.component("desktop")]
}

ael.Decision("bot_runs_admit_turns_by_run_window") {
    title = "Bot run windows admit turns"
    statement = "A bot thread starts only server-marked turns while its run's admission window is open, and the window keeps the run's admitted server turns across restarts."
    description = "Introduced by r4code#13 and implemented in PR #40, extended by r4code#49. The run opens a window for its thread before launch and closes it when the run settles, rebuilding windows from runs still running after a restart together with every server-started run in that thread, so continuations and async answers admitted before the restart stay admitted while client turns stay refused. A server continuation dropped because the window closed releases its request, clearIfCurrent when present, so the adapter's wake latch is not left armed. Startup recovery that cannot read a run's thread shell settles the run as failed and closes its window instead of leaving the row running and holding a concurrency slot. The usage-limit sweep skips bot threads whose window closed or whose bot was deleted; resuming a bot thread does not add a second slot: maxConcurrentRuns counts running runs, not turns, while its run is open. Client turns in a bot thread are refused before enqueue; only a turn marked serverStarted starts, and only while the window is open. Pause lets the started run finish but refuses later turns; archive interrupts running runs and cancels the queue."
    rationale = "Every bot execution must belong to one counted run so concurrency limits, member access, archive, and tools that act for a run cannot be bypassed by writing into its thread; rebuilding open windows from running rows plus the thread's server-started runs lets a restart resume only the server work the bot actually owed, and settling a run recovery cannot follow releases its slot."
    rejected_alternatives = {
        client_turns_in_bot_threads = "Accepting ordinary messages in a bot thread starts untracked turns outside the concurrency limit and after the run or archive ended."
        trust_message_id_only = "Deriving membership from the message id would let a client pick a board-shaped id or continue a finished run; the server-stamped window and serverStarted flag must both hold."
        in_memory_only_window = "A window that exists only in memory could not recover after a restart; the registry rebuilds it from the run rows the database still has running and the thread's server-started runs."
        rebuild_window_with_own_turn_only = "Rebuilding a window with only the run's own message drops a server continuation or async answer admitted before the restart, and the bot thread then refuses a turn it already owed."
        leave_failed_recovery_running = "A recovery that cannot read the thread shell would leave the row running and its window open, holding a concurrency slot until something else settles it."
        drop_closed_window_continuation_without_clearing = "Returning when the window is closed without clearing the current continuation request leaves the provider adapter's wake latch armed."
    }
    governs = [ref.component("server")]
}

ael.Decision("bot_answers_are_human_acts") {
    title = "Bot answers are human acts"
    statement = "Only a live run's mentioner, the owner's session, or an unlinked, sender-thread-free, threadless owner-approved MCP client answers a bot run."
    description = "Introduced by r4code#13 and implemented in PR #40; the owner-answer path follows the member answer rules from r4code#24 and #34, and r4code#55 closes the peer-link gap. Answering a bot run's runtime request is refused unless the run is open and the actor is the member the run acts for or a verified owner session. An outside MCP client answers as the owner only when it has no thread of its own, is present as a client, is not linked (linked !== true) and carries no sender thread; a linked environment's agent call, even at full access or forwarded by a peer, is not a human owner answer and is refused before dispatch with no runtime-request.respond emitted. The owner grant is the internal ownerAnswer option emitted only by the owner's WebSocket session or that single MCP predicate, and the same predicate decides the pre-dispatch refusal on a bot run; the orchestrator never derives owner from command fields, an absent requestedByMemberId, or an MCP write stamp. No agent thread answers a run, and an absent or unattributable caller never counts as the owner: the MCP handler and WebSocket refusal fail closed and the orchestrator refuses by default unless the member identity matches positively."
    rationale = "A bot runs in a thread the owner cannot type into, so its questions and approvals still need a person; letting an agent answer its own run would turn an approval or question into self-authorization and let a mention escape the person who started it. A peer link carries another environment's agent, not a person at this environment, so full access on the link cannot make its tool call an owner approval. Deriving owner from the MCP write stamp would repeat the same gap because writeProvenanceOf reads every threadless client, linked included, as owner."
    rejected_alternatives = {
        any_editor_answers = "Letting any project editor answer a run would let a different member speak for the mentioner and change work started on another person's behalf."
        agent_threads_answer = "A thread or agent turn answering a run would let the agent approve or answer its own question without a human, so every agent-thread answer is refused."
        any_mcp_client_answers = "Treating every MCP client as the owner would let a peer-linked environment's agent answer a run; only a threadless, unlinked, sender-thread-free owner-approved client qualifies (r4code#55)."
        peer_link_full_access_is_owner = "Accepting a full-access peer link as the owner would let an agent in another environment answer a bot run for this environment's owner; a link is another environment's agent, not a person (r4code#55)."
        absent_or_unattributable_is_owner = "Reading an absent or unattributable caller as the owner would let a lost identity approve or answer a run; permissions fail closed."
        owner_from_mcp_write_stamp = "Deriving owner from the MCP write stamp would let a linked threadless client pass as owner, because writeProvenanceOf returns owner for every client with no thread."
    }
    governs = [ref.component("server"), ref.component("contracts")]
}

ael.Decision("bot_notes_use_versioned_writes") {
    title = "Bot notes use versioned writes"
    statement = "A bot's notes change only through version-checked writes, and a run replaces the version its prompt carried."
    description = "Introduced by r4code#13 and implemented in PR #40. Every bot write reads the bot under one lock; a settings save never writes notes, an editor notes save carries the version it read and gets notes_conflict when stale, and a run's rewrite is bound to the version its prompt carried with one conditional update that advances both the run and bot versions. Creation, status, and notes writes append their event in the same transaction and reconcile the in-memory cache on commit or interruption."
    rationale = "Notes are the bot's persistent memory and are read at the start of a run; a last-writer-wins save from an open editor or a slower run would silently erase what another run or the owner wrote."
    rejected_alternatives = {
        last_writer_wins = "An editor or slower run overwriting newer notes loses memory with no conflict signal, and a stale settings save could restore old status or notes."
        separate_memory_service = "A separate store for notes would need its own transaction and recovery path; the bot row already carries the version and event boundary."
    }
    governs = [ref.component("server"), ref.component("contracts")]
}

ael.Decision("bot_management_is_owner_only_and_agent_first") {
    title = "Bot management is owner-only and agent-first"
    statement = "A project's bots are managed from its sidebar and through MCP bot tools under one fail-closed rule: owner-attributed full-access callers create, edit, pause, resume, or archive them, and project readers list bots and their runs."
    description = "Introduced by r4code#83. Every project visible in the web sidebar lists its bots and, under each bot, its recent runs and threads; a run's thread opens through the ordinary thread route, and the board bot section and mention flow remain. The sidebar does not subscribe to every visible project's full snapshot: it subscribes only to expanded projects or projects already known to have bots, or to a bounded summary of bots and latest runs without events; full bot detail stays on the board. Create, edit, pause, resume, restore, and archive controls appear only when the session holds the bot management permission, while project members see the bots and runs read-only. Desktop renders the same web sidebar; the React Native mobile clients are out of scope for this sidebar surface in this issue and keep board mentions as their bot entry point. MCP exposes the same operations with no UI-only gap: project-bot reads list bots, runs, and events for a project the caller can read (defaulting to the calling thread's project), and owner-only writes create a bot, edit it with the existing versioned notes rule, or set its status. Bot management writes use a dedicated owner-only administrative write declaration in McpToolAccess: the caller must be live and at full access/default (the same bar as changing project settings), not linked at all (including a call forwarded from a peer), not a bot's own run, and stamped with owner provenance by the MCP dispatch edge; a member stamp, the unattributable marker, and any absent stamp are refused. The web RPCs stay owner-only (settings-write scope, no member rule) and members keep their existing read subscription. Agents already create new threads through t3_thread_launch, so thread creation needs no new gap-filling tool."
    rationale = "Bot administration decides which harness, tools, credentials, and limits run as a project principal, so it must not become reachable by a member's agent relay, an unattributable call, a linked environment, or a bot run merely because the UI control lives in a new surface. Reading bots and their runs follows the project read membership that already lets members see the board and threads, while every write is owner-attributed on both paths; keeping the sidebar and MCP on ProjectBots' single service preserves notes versions, events, locking, and archive behavior."
    rejected_alternatives = {
        ui_only_bot_controls = "Leaving create, edit, pause, and archive only in the sidebar breaks agent-first parity; every UI action needs an MCP tool with the same fail-closed permission."
        member_editors_manage_bots = "Letting a project editor manage bots would raise the existing owner-only RPC boundary and let a member change a principal that runs with declared tools and host credentials."
        unattributable_or_absent_is_owner = "Reading an absent or unattributable provenance as the owner would let a member's agent relay or an unreadable run create, pause, or archive project bots."
        bot_runs_manage_bots = "A bot's own run is a confined project principal and may not create or alter bots, so bot management writes are refused inside bot runs."
        duplicate_bot_service = "A second implementation behind MCP would diverge from the RPCs on notes versions, events, locking, and archive cancellation; both paths call ProjectBots."
    }
    governs = [ref.component("server"), ref.component("web"), ref.component("contracts"), ref.component("client_runtime")]
}

ael.Decision("workflow_answers_name_their_asking") {
    title = "Workflow answers name their asking"
    statement = "A workflow answer names the asking it answers, and the asking's receipt tracks the claim in force so a same-session retry succeeds without answering again."
    description = "Introduced by r4code#8 and implemented in PR #35 with migration 135; r4code#43 keeps the receipt aligned with the claim in force across a wait reopen, and r4code#68 makes that reopen idempotent and keeps closed-asking refusals accurate. The workflows.answer call accepts the question's askedAt from web and notch; a stale asking, late answer, or losing answer fails with WorkflowInputError, while a session retrying the claim in force with the same content succeeds from a receipt keyed by (run, name, askedAt) that stores the session and a SHA-256 digest of the canonical fields. The question codec decodes a claimed value after the claim: a value that passes the JSON Schema but fails the codec reopens the wait with the same opened_at and clears that asking's receipt, so no receipt of the rejected claim survives the reopen. Reopening is keyed by the fresh wake token: it clears the wait's signal and asking's receipt only when the wait still carries an older token, so replaying the same reopen after a crash changes nothing and a winning claim recorded under the reopened wait keeps its wake and receipt. While the asking is reopened, a retry of the rejected answer is a new claim that the codec rejects again and reopens; once another versioned answer (one with askedAt) is claimed, accepted, and leaves its asking's receipt, the rejected answer's retry fails with WorkflowInputError saying someone answered it first and the accepted claim's retry succeeds. That refusal stays someone answered it first after the asking closes, as long as the accepted answer's receipt exists; a closed asking without a receipt (withdrawn, timed out, or won by a plain signal without askedAt) fails with answered, withdrawn or timed out. A caller omitting askedAt keeps the legacy signal path for older clients, and workflows remain owner-only."
    rationale = "Two clients or a reconnect can answer one question at once; without the asking version a pending answer could wake whatever question reuses the name next, and without a content receipt a retry after a lost reply looks like a rival answer. A claim that the question codec rejects was never applied, so its receipt would acknowledge the wrong answer and refuse the one that did apply; clearing only the reopened asking's receipt keeps older askings' retries intact. A reopen that clears unconditionally can replay after a crash and undo the winning claim it already started, so the fresh wake token makes the replay converge, and keeping an accepted answer's receipt after close lets the refusal name the answer that won instead of a withdrawal or timeout, while a plain signal leaves no receipt to name it."
    rejected_alternatives = {
        accept_latest_answer = "Last-writer-wins lets a late answer to an already answered or re-asked question change the outcome or answer a future wait."
        drop_duplicate_silently = "Returning success for a losing answer or dropping a stale one hides that the person's answer did not apply, so refused answers raise a clear error."
        store_answer_text_as_receipt = "Keeping the full answer would retain user content; the receipt stores only the session and a SHA-256 digest of the canonical given fields."
        keep_rejected_answer_receipt = "Keeping the receipt of a claim that failed the question codec would let that rejected answer's retry be acknowledged while the accepted answer's retry is refused, inverting which answer the asking accepted."
        replace_receipt_on_conflict = "Replacing an existing receipt when a new claim conflicts would hide a reopen that failed to clear its asking's receipt; two claims for one asking are a bug, not an update to the current answer."
        reopen_clears_unconditionally = "Running the reopen's clear on every replay would let a crash after a winning claim reset that wait and delete the winner's receipt; the fresh wake token makes the reopen idempotent."
        closed_asking_refused_as_withdrawn_or_timeout = "Reading a closed wait's missing row as withdrawn or timed out tells a rejected retry the loser's story after another answer won it; the accepted answer's receipt identifies the winner."
    }
    governs = [ref.component("server"), ref.component("contracts"), ref.component("web"), ref.component("desktop")]
}

ael.Decision("runtime_answer_delivery_is_tracked") {
    title = "Runtime answer delivery is tracked"
    statement = "A runtime request records its answer separately from a delivery state that the worker confirms or recovery marks unconfirmed."
    description = "Introduced by r4code#8 and implemented in PR #35. A runtime request carries requestedByMemberId and delivery values pending, applied, next_turn, or not_applied. The worker confirms applied when a steer or native response lands, next_turn when it queues behind active work, and not_applied when the steer fails or the provider instance is disabled; startup recovery marks still-pending answers not_applied and never resends a lost native response or steer, except an unread steer requeued as a new next_turn. The runtime-request.delivery.confirm command is internal, and only one answer wins."
    rationale = "Storing an answer is not the same as the harness receiving it; the person needs to know whether the agent got the answer, and a restart between persist and delivery must not silently lose the answer or replay a response the provider may already have taken."
    rejected_alternatives = {
        mark_answered_as_applied = "Showing one answered state claims the agent received an answer that may only be queued, refused, or lost in a restart."
        replay_pending_answers_on_restart = "Resending a native response or steer after restart can duplicate an answer the provider already took; recovery marks it not_applied and offers Continue thread."
    }
    governs = [ref.component("server"), ref.component("contracts"), ref.component("web")]
}

ael.Decision("voice_results_quoted_until_person_speaks") {
    title = "Quoted voice results block new tasks"
    statement = "An OpenAI Realtime voice hears agent results only as quoted user data and sends no task until the person speaks again."
    description = "Introduced by r4code#12 and implemented in PR #41. The server owns the OpenAI Realtime sideband and exposes one send_to_agent tool; each tool call becomes one queued message from the caller with command and message ids derived from the call and tool call ids, bounded to 8000 characters. The agent's final reply reaches the voice as one fixed framing line plus the text as a JSON string in a user message, never a system message; once quoted output enters, every send_to_agent is refused with not_sent until input_audio_buffer.committed arrives, and only a task's confirmed result is spoken. Server notes for waiting, failure, stop, or an unreadable task tell the voice without granting agent text system authority (r4code#47). Hanging up stops following tasks but never the tasks themselves."
    rationale = "The agent's reply can quote a README, issue, or web page that contains instructions; giving that text system authority or allowing the model to answer it with a tool call would let third-party text steer the coding agent, so only the person's own audio authorizes the next task."
    rejected_alternatives = {
        system_note_with_markers = "Agent text as a system message with delimiter markers could close the markers and pass itself off as server instructions; a JSON-string user message has no delimiter to close."
        per_response_guard = "Blocking only the response to the quoted note let a tool call from a server note or a retry after refusal through; the barrier belongs to the session until the person's audio clears it."
        voice_approves_requests = "The voice cannot approve a pending tool or permission request; it only tells the person the run waits."
    }
    governs = [ref.component("server"), ref.component("contracts")]
}

ael.Decision("thread_call_lifecycle_is_server_owned") {
    title = "Thread call lifecycle is server-owned"
    statement = "One server-owned call per thread ends on hangup, provider close, deletion, lost access, or a disconnect grace."
    description = "Introduced by r4code#12 after r4code#11 and implemented in PR #41; r4code#47 hardens its watchers and clean-close classification. A call is keyed by thread and holds a reconnect grace of 20 seconds while no client follows it; it ends on hangup, provider close or error, thread deletion reported as provider-closed so older clients decode it, loss of the member's access to the thread, or the grace expiring. A provider WebSocket closed cleanly reports provider-closed, while only an abnormal socket failure reports provider-error. The deletion watcher, the member-access watcher, and task following retry transient projection read or stream failures after a delay instead of spinning or abandoning the call; a task whose run cannot be read is marked failed and reported to the voice. The server orders voice tool calls through one consumer, follows each task independently, and hangs up a provider call exactly once even when negotiation fails, the service closes, or the call arrives after closing. Audio and transcripts are never persisted."
    rationale = "The provider key and sideband stay on the server so a reconnecting client keeps its task, and an event stream failure must not be mistaken for a deletion or access loss, spin a watcher, or leave a remote call running without an owner; retries wait before trying again and a task whose result cannot be read is surfaced to the voice instead of staying silently in progress."
    rejected_alternatives = {
        client_owns_sideband = "Putting the provider control channel or key in the browser leaks the key and loses task state when a client disconnects."
        new_end_reason_for_deletion = "Adding a new end reason breaks strict decoders in older clients; deletion reuses provider-closed which every client already decodes."
        close_without_hangup = "Ending only the local map leaves the provider call running and billed with nobody responsible, so negotiation failure and service shutdown hang it up once."
        retry_without_backoff = "Re-subscribing or rereading immediately after a failed stream or projection read spins on a persistent failure; watcher and follow retries wait a fixed delay like the deletion watcher."
        silent_task_follow_failure = "Ending the follow fiber on a transient projection read leaves the task marked running with the call stuck on Working and the voice never hearing its result or failure; the slice is retried and persistent loss marks the task failed and tells the voice."
        clean_close_is_provider_error = "Treating every socket failure as provider-error reports a normal WebSocket close as an error and triggers a redundant provider stop; a clean close reports provider-closed and only abnormal socket errors report provider-error."
    }
    governs = [ref.component("server"), ref.component("contracts"), ref.component("client_runtime"), ref.component("web"), ref.component("desktop")]
}

ael.Decision("member_provenance_is_rechecked") {
    title = "Member-stamped work is rechecked"
    statement = "Every action carries server-stamped provenance distinguishing the owner, a member, or an unattributable relay that never counts as the owner, and every queued send, wake, run start, call, scheduled task fire, workflow step, workflow resume or signal, and buffered signal delivery rechecks it."
    description = "Introduced by r4code#24 and extended through r4code#34, #35, #40, #41, and #49. The session decides a board author, voice caller, or member id, never the payload; messages, queued runs, board posts, bot runs, calls, scheduled tasks, and workflow runs carry the server-stamped requestedByMemberId. Every tool whose McpToolAccess declaration writes a thread or the board is stamped at the MCP dispatch edge with the calling run's member stamp, with owner absence when the calling run is the owner's (and the owner for a threadless owner-approved client), or with a reserved unattributable marker outside the ProjectMemberId format when a thread call's run cannot be read; a write tool declared without that stamping requirement is refused at construction. The tools that write threads or the board today (t3_thread_send, t3_thread_send_attachments, create_threads, t3_thread_launch, delegate_task, and board posts) are examples, not the scope. The unattributable marker is never read as the owner by memberMayRunProject, withheldMemberWords, agentChain, promote-to-steer, or automatic continuation, and never matches an answerer. Absence of a stamp means owner only for authenticated owner sessions, owner-approved threadless MCP clients, and work the owner started; an agent chain with no active run starts unattributable instead of owner, and words propagated into a queued send, continuation, or steer follow-up keep the calling run's stamp. Scheduled tasks and workflow runs persist the member stamped at the MCP dispatch edge, together with an explicit owner seal for new owner-started work. Every workflow run started while another workflow run is executing inherits that initiating run's member stamp, owner seal, or unattributable marker by context at the WorkflowEngine.start boundary, whether invoke, start, or any later workflow API creates it; invoke and start are examples, not the scope. A workflow run started with no executing workflow run inherits from its explicit parent when it has one, and otherwise takes its member from the MCP dispatch edge; an owner seal is written only when the start comes from an authenticated owner session, an owner-approved threadless MCP client, a run already sealed as the owner's, or an engine-originated trigger: a schedule tick, a forge issues or pull requests poll, or a request to a hook endpoint. A start or invoke made by a caller, a tool, or an executing run follows context inheritance or the MCP dispatch edge even when the named workflow has triggers, and a trigger's payload such as a request body, issue, or pull request is data, not identity, and adds no member. Reading trigger hook paths or any future trigger secret is owner-only through the same workflowCaller owner predicate as resume and signal and is refused to member, unattributable, or linked callers; workflow hook tokens rotate and retire old paths fail-closed under workflow_hook_token_rotation, including automatically when a member's access to a shared project is revoked. No new row is left with none of a member stamp, owner seal, or unattributable marker, and a start with no attributable member or owner origin is written with the unattributable marker rather than as the owner. A new scheduled task or workflow run writes its member stamp, owner seal, or unattributable marker in the same row insert, never with a later update, so an unsealed legacy parent cannot produce a sealed child and a child of an unsealed legacy run is written as unattributable. When a scheduled task fires or a workflow step starts or receives work, grants are rechecked for both the stored member and the caller, before any step is dispatched, including to a linked environment; the unattributable marker, a revoked member, or a member whose access to the step's project cannot be established fails closed without dispatching work. Rows written through MCP without a stamp before r4code#49 stay read as the owner (absence), and work queued at upgrade can start as the owner's once; after this change no new absence is produced from an agent relay. A scheduled task row written before migration 138 without a member stamp or owner seal is legacy: in a single-member project it still runs as the owner's, while in a shared project it does not run as the owner's and pauses with a visible reason when it fires or is run now, disabling itself and recording the refusal as its last run error until the owner re-enables or edits it, which seals it as the owner's; a member edit stamps it with that member and never with the owner seal. A workflow run row written before migration 137 without a member stamp or owner seal is legacy: in a single-member project it keeps running as the owner's, while in a shared project it does not dispatch an agent step as the owner's, failing closed with a visible reason and holding the run paused until the owner explicitly resumes it, which seals it as the owner's; automatic resume, sweep, and places never seal it, and a member or unattributable caller cannot seal it. A member RPC names its project or thread and passes the ProjectMemberRpc editor or viewer rule, and queued work is checked again when it starts: a bot run whose mentioner lost editor access is cancelled, wakes are refused, voice sends are refused and active calls end with access-revoked, and the provider start gate checks both the person who asked and the person whose words are sent. Changes to grants end member sockets so subscriptions restart. r4code#72 closes two server-originated paths where absence could pass as the owner's. The wake a DelegatedTaskQuestionReactor sends to a parent thread for a delegated child task's pending question carries the provenance of the child run that owns the request: a member stamp is copied verbatim, an owner-started child run inherits the owner's absence from its readable stored run, and an unresolvable child run, node, or partial projection stamps the reserved unattributable marker instead of leaving the field absent; the parent wake run is queued and rechecked like any other member-stamped run, so a revoked member's wake never runs as the owner's. Workflow resume and signal carry the caller's provenance from the transport into the workflow engine and record it: a member's signal stores that member on the signal sender persisted with the buffered or claimed wait, and a question answer stamps it when the question schema carries the field; a member's resume records that member as the run's last resumer in workflow_runs.resumed_by_member_id, overwriting the previous value, while an owner or internal resume sets it null, and a member resume never changes the run's initiating member stamp or owner seal; an unattributable marker, an unreadable caller, or a linked MCP caller (including one forwarded from a peer) is refused before the workflow changes, failing closed instead of counting as the owner; only a positive owner attribution, meaning the authenticated owner session or an unlinked, sender-thread-free, owner-approved threadless MCP client, may seal a legacy run as the owner's on explicit resume. Signal sender member validation is one predicate: a signal whose caller names a member is accepted only while ProjectMemberGrants is available and that member exists with an editor grant checked with memberMayRunProject on the destination run's project when that run has one, or with at least one editor grant when the destination run has no project; the unattributable marker, an unavailable grants service, a revoked member, or a member without access to the destination run's project is refused before any wait is woken or mail stored. A member resume uses the same member-for-destination predicate before recording the resumer or resuming. A buffered signal is revalidated with that same predicate against the stored sender's member before delivery on both delivery paths, the late check in signalWait after mailPut and deliverEarly when a wait opens, using the destination run's project when it has one and otherwise at least one editor grant; if revalidation fails, the kept signal is deleted from the mailbox without claiming or waking the wait and the refusal with the signal id, waiting run and wait, and stored member is logged. A sender with no member stamp, meaning the owner or an internal engine call, keeps its delivery. Absence of a dispatch stamp is an internal engine call: it records no member and never seals a run as the owner's. Channel signals additionally check the channel's single-project binding: an existing binding must be the member's editor project, an unbound channel is bound to a member signal only when the member edits exactly one project, and a member who edits more than one project cannot bind an unbound channel; a conflicting legacy channel refuses signals. The owner of a workflow resume or signal is never derived from the MCP write stamp alone or from an absent member stamp."
    rationale = "A member can lose access or be removed while work waits in a queue or a stored schedule or workflow run fires later; trusting a client-stamped identity, only checking at enqueue or dispatch, reading an unattributed agent relay as the owner, or stamping only a hand-maintained tool list would let a revoked member's queued message, wake, bot run, scheduled task, workflow run, or withheld words still act on a project they can no longer reach, or let a new write tool create owner work by omission. A recurring legacy row cannot keep reading as the owner forever: without an explicit owner seal, a shared project pauses it for the owner to reclaim, while a single-member project keeps its existing owner work. Inheritance at the WorkflowEngine.start boundary covers every workflow API, not only the one that records a parent wait, so a run started by a member's workflow step cannot escape as owner work. A reactor wake or workflow action that omits the actor when it is unknown reads as the owner's, so those paths stamp the unattributable marker or refuse instead of relying on absence, and recording the member who resumed or signalled keeps an owner's run from being continued or answered as though the owner had done it, and revalidating a buffered signal keeps a member who lost access from waking a wait after the signal was stored. A hook path seen before paths became owner-only, or still valid after a revocation, can mint owner-sealed runs; rotation retires it immediately."
    rejected_alternatives = {
        trust_payload_author = "Letting a request name its member lets a member impersonate another or the owner; the transport derives identity from the authenticated session."
        check_only_at_enqueue = "Queued messages, wakes, and runs outlive the role that created them; rechecking at start and on grant change makes revocation effective."
        filter_by_scopes = "Scopes cannot name a project, so project roles need per-RPC project and thread rules rather than broader token scopes."
        absent_means_owner_for_agent_relay = "Reading every absent member stamp as the owner lets a member's agent relay work through MCP as the owner; revocation then misses the queued run, the withheld words, the bot chain, and promoted or continued turns."
        unattributable_reads_as_owner = "Treating an unattributable relay as the owner would let work with no valid actor pass member checks and escape withholding."
        mcp_write_without_stamp = "MCP writes into another thread carry only senderThreadId, so a run created for a member is indistinguishable from the owner's."
        stamp_per_tool_list = "Listing which tools stamp provenance leaves every write tool outside the list, including one added later, able to create owner work by omission; the stamp belongs at the MCP dispatch edge and a write tool without the declaration is refused."
        unstamped_write_tool_builds = "Letting a declared write tool build without the stamping declaration reintroduces the same omission one declaration at a time; construction refuses it like a missing access declaration."
        legacy_absence_backfilled = "Rewriting pre-existing absent stamps as unattributable would retroactively cancel owner work queued before the change; absence at upgrade stays an owner read for queued work once, while recurring legacy rows are bounded separately."
        legacy_provenance_rows_unattributable = "Reading pre-existing scheduled task and workflow run rows without requested_by_member_id as unattributable would break the owner's existing scheduled tasks and workflow runs; unsealed legacy rows stay owner work only in a single-member project and pause for the owner's explicit re-enable, edit, or resume in a shared project."
        legacy_provenance_rows_run_as_owner = "Letting unsealed legacy scheduled tasks and workflow runs keep running as the owner's by absence in a shared project gives recurring owner work no bound after member access can change; pausing them for the owner to reclaim keeps existing owner work reachable without treating absence as a permanent owner claim."
        owner_absence_seals_legacy = "Using only a null requested_by_member_id to mean the owner cannot distinguish rows written before migrations 137 and 138 from newly owner-started work; an explicit owner seal lets new owner work run while a shared project pauses legacy rows until the owner reclaims them."
        inherit_only_invoke_children = "Inheriting provenance only for invoke's parent-wait children leaves start, onEnd-started runs, and any later workflow launch API creating runs with no member and no owner seal when they run outside the MCP fiber; the rule belongs at the WorkflowEngine.start boundary, where the executing run's provenance is read by context."
        member_readable_hook_paths = "Letting a member read a trigger hook path or any future trigger secret lets the member POST to it and mint owner-sealed runs, and keep doing so after their access is revoked; hook paths and trigger secrets are owner-only and refused to member, unattributable, and linked callers."
        reactor_wake_without_provenance = "Sending the delegated-task question wake without requestedByMemberId leaves the parent's new run reading as the owner's work when a member delegated the task and lets a revoked member's wake keep owner privileges."
        unreadable_wake_child_as_owner = "Treating an unresolved child run or a partial projection as owner absence lets an unreadable task wake work as the owner; the reactor stamps the unattributable marker instead."
        member_resume_or_signal_unrecorded = "Letting a member's resume or signal reach an owner's workflow without recording the member hides who continued or answered the owner's run and attributes the action to the owner."
        member_resume_changes_run_provenance = "Overwriting the run's requested_by_member_id on a member resume would turn the owner's run into the member's and lose the owner seal; the acting member is recorded apart from the run's initiating provenance."
        unattributable_workflow_action_as_owner = "Reading the unattributable marker, an unreadable caller, or a linked MCP caller as the owner lets a lost identity continue or feed an owner's workflow; resume and signal fail closed."
        owner_from_workflow_write_stamp = "Deriving the owner of a workflow resume or signal from the MCP write stamp alone would let a threadless linked client pass as the owner, the gap r4code#55 closes; owner attribution is positive and linked callers are refused."
        buffered_signal_delivered_unchecked = "Delivering a signal kept in the mailbox by its stored sender when the wait opens or opens during a signal, without rechecking the stored member, would let a member removed or revoked after the signal arrived still wake an owner's wait; both delivery paths revalidate the stored member and discard the mail without waking when it fails."
        stale_hook_path_until_owner_rotates = "Leaving a hook path that a member already saw valid until the owner replaces it lets a revoked member keep minting owner-sealed runs; rotation retires it automatically on revocation or on owner request (r4code#73)."
    }
    governs = [ref.component("server"), ref.component("contracts"), ref.component("client_runtime")]
}

ael.Decision("workflow_hook_token_rotation") {
    title = "Workflow hook tokens rotate"
    statement = "Workflow hook bearer tokens rotate on owner request and on member revocation, and only the persisted current token of a registered hook starts a run."
    description = "Introduced by r4code#73 as the follow-up of r4code#49 and r4code#71. Hook identity stays the workflow name and hook name with its /api/hooks/<hookId>/<token> path; the workflow_hooks row is the single source of truth, and hook listing and every delivery resolve its current token from the store instead of an engine-lifetime or definition-load copy, so reloads, restarts, and concurrent engines agree; if the row cannot be read, delivery fails closed instead of falling back to a cached or empty token. Registering a hook keeps an existing row's token across reloads and restarts; a new hook gets a fresh CSPRNG token. The owner rotates one currently registered hook through the owner-only RPC or MCP action: the server generates 32 random bytes as a base64url token, replaces the row atomically, and returns the new path; an unknown workflow or hook fails closed without changing a token. After rotation the previous path, an unknown token, and any token of a removed or no-longer-registered definition all get the same not-found answer from the hook endpoint and Option.none from delivery: no run starts, no run or idempotency row is written, no rate-limit budget is spent, and no owner-sealed run is produced; a racing earlier rotation response's token also fails once overwritten. When an existing member is removed, loses a project grant, or is downgraded in a project that has member grants (a shared project), every persisted workflow_hooks row rotates with fresh distinct tokens in one atomic write before the grant change is confirmed; if rotation fails the revocation fails with grants, sessions, and pairing links unchanged, adding a member or project does not rotate, and rows of disabled or unloaded workflows rotate too so re-enabling or re-adding a definition never revives an old path. Listing paths and rotation are owner-only in both the UI RPC and MCP: the workflows.hooks and workflows.rotateHook RPCs require an owner WebSocket session with access:write, while the t3_workflow hooks and rotate_hook actions require a full-access/default MCP caller whose workflowCaller kind is owner (an unlinked, sender-thread-free threadless client, the same single predicate used by workflow resume and signal, r4code#72); member, unattributable, absent, linked (including peer-forwarded and sender-thread), bot-run, and agent-thread callers (including an owner run's thread) are refused before reading a path or changing a token, and owner is never derived from McpWriteProvenance or the MCP write stamp alone. Member WebSocket sessions are refused by the member RPC default-deny rule and lack access:write; UI hooks controls render only for the owner while the server stays authoritative; workflows off refuses owner listing and rotation with the existing off error while revocation still rotates persisted rows. A request authenticated by a valid current token stays an engine-originated trigger that seals its run as the owner's."
    rationale = "A member who saw a hook path before paths became owner-only, or whose access was later revoked, could keep posting to it and mint owner-sealed runs; a token stored once and compared against an engine copy keeps that hole open. Automatic rotation on revocation closes it without waiting for the owner to notice a suggestion, at the cost that external senders must copy the new path from the Workflows hooks view, CLI, or MCP. The persisted row as source of truth makes rotation immediate across reloads, restarts, and concurrent engines, and one positive owner-only rule keeps the bearer secret from members, linked callers, and bots: the UI RPCs use the owner's WebSocket session with access:write, while MCP requires a full-access/default caller whose workflowCaller kind is owner."
    rejected_alternatives = {
        suggest_rotation_instead_of_rotating = "Marking a hook for suggested rotation after member revocation leaves the previously seen path valid until the owner acts, so a revoked member can keep minting owner-sealed runs; rotation happens before the revocation is confirmed."
        engine_cached_token = "Holding the token in the engine or definition load lets the old path keep matching after rotation until restart or reload, and lets concurrent engines disagree; delivery reads the persisted row."
        only_registered_hooks_rotate_on_revocation = "Rotating only currently loaded hooks leaves disabled or removed workflow rows holding old tokens that work again when the workflow is re-enabled or re-added; every persisted row rotates."
        rotation_failure_leaves_revocation_committed = "Committing a member revocation when token rotation failed leaves the old path valid with access revoked; revocation fails closed with grants unchanged."
        rotation_keeps_previous_token_valid_grace = "Allowing an overlap window for the old path lets a previously seen or revoked token start owner-sealed runs during it; the old token fails closed immediately."
        owner_from_mcp_write_stamp_for_hooks = "Deriving owner for hook listing or rotation from McpWriteProvenance or the write stamp alone reads a threadless linked client as owner, repeating the gap r4code#55 closed; hooks use the shared workflowCaller owner predicate under the full-access/default declaration."
        hook_paths_ui_only = "Serving listing and rotation only in the UI breaks agent-first parity; both the owner RPCs and the owner-only t3_workflow actions expose the same operation with the same permissions."
    }
    governs = [ref.component("server"), ref.component("contracts"), ref.component("client_runtime"), ref.component("web"), ref.component("desktop")]
}

ael.Decision("workflow_channels_are_single_project") {
    title = "Workflow channels belong to one project"
    statement = "A workflow channel is bound to at most one project, and waits, channel signals, step signals, and signalAll that would span projects fail closed with a clear error while existing multi-project channels stay blocked while they hold waits or live mail and are released once empty, without deleting data."
    description = "Introduced by r4code#116. A channel is identified by (workflow, channel) and its binding lives in workflow_channels. A run with a subject project that opens a wait on a channel binds an unbound channel to that project; a run with no project leaves an unbound channel unbound, while a bound channel refuses a run with no project or another project and a conflicted channel refuses a new wait or reopen while it still has an open wait or live (unexpired) channel mail. Once a conflicted channel has no open waits and no live mail, the next project-scoped claim (a wait open or a step channel signal) releases it and binds it to that project automatically. A member channel signal against a bound channel must hold editor access to the bound project; against an unbound channel it never creates a binding (it buffers the signal with its member stamp, delivers it only to a wait in a project that member edits, and discards it when a wait outside that project opens), refuses that member's signal as ambiguous when the member edits more than one project, and refuses it as action-refused when the member has no editor project; a member channel signal cannot release a conflicted channel. A channel signal from a step carries the calling run's subject project and binds, checks, or releases the channel the same way; an owner or other internal channel signal never creates a binding or releases a conflict and cannot signal or buffer on a conflicted channel. A bound channel refuses delivery to an existing wait whose run is in another project or has no project. signalAll checks every target workflow's binding against the calling step's project and every waiting run's project before waking any wait, returning WorkflowInputError. Channel refusals fail closed as WorkflowInputError with messages stating that a workflow channel cannot span more than one project; MCP t3_workflow signal surfaces them as invalid_request, and a refused wait pauses the run with the reason in its detail shown by the Workflows UI and MCP read. Migration 140 backfills bindings only from existing waits' run subject project; member channel mail, expired mail, and waits without a project never create a binding; channels observed in more than one project are stored as conflicts with their sorted project ids and logged at startup, with no wait or mail row deleted. Conflicted channels refuse new waits, reopens, signals, buffering, and signalAll while any wait on them remains open or any live channel mail remains; once both are gone, the next project-scoped claim releases the channel and binds it to that project automatically. Owner, project-free, and member signals never release a conflicted channel, and run-addressed signals and cancels on existing waits still reach them."
    rationale = "Workflows run for one project, and a channel is shared state between runs of the same workflow; allowing the same channel to serve several projects creates silent cross-project delivery with ambiguous ownership and permissions. Binding the channel once, at the first project-scoped wait or step signal, makes ownership explicit and keeps the check fail closed even after the first wait closes and on later restarts, while a member signal on an unbound channel buffers without binding so a member cannot claim a channel for their project and block another project's runs. Legacy member mail does not bind a channel during migration either, since a member's current editor project is not proof that existing waits or future runs on that channel belong to it. Rejecting ambiguity instead of guessing which project an owner or member meant prevents a signal from waking work in a project its sender cannot access. Existing multi-project channels cannot be assigned to one project without changing which runs a signal wakes, and deleting their waits or mail would lose user data, so they are recorded as conflicted and blocked while waits or live mail remain, and released by the next project-scoped claim once both are gone while the rest of the workflow system keeps working."
    rejected_alternatives = {
        pick_latest_or_first_project_for_existing_channel = "Choosing one project for an existing multi-project channel silently hides or strands waits and signals for the other project; recording the conflict keeps the decision visible and reversible."
        delete_existing_multi_project_waits_or_mail = "Deleting legacy waits or buffered signals to satisfy the invariant destroys user work; migration 140 only records conflicts and blocks new channel use until no waits or live mail remain and the next project-scoped claim releases the channel."
        manual_conflict_resolution_only = "Requiring an operator to edit or delete the conflict row leaves a legacy channel blocked forever after its waits close and its mail expires, a one-way door; the next project-scoped claim releases the empty conflict while it still fails closed as long as any open wait or live mail remains."
        per_wait_project_check_only = "Checking only the signalling member against the destination wait leaves owner and internal signals free to wake whichever project waits first, and lets a channel alternate projects between runs; ownership belongs to the channel itself."
        ambiguous_member_binds_any_editor_project = "Letting a member who edits several projects bind a channel by guessing one makes the signal succeed in a project the caller may not have meant; refusing and asking for a run-scoped address keeps the binding deterministic."
        bind_on_owner_mail = "Owner and internal signals can address any project, so binding a channel when an owner buffers a signal would let mail without a project decide ownership; only a project-scoped wait or step signal binds an unbound channel."
        bind_member_signal_on_unbound = "Letting a member signal bind an unbound channel to the member's only editor project before any wait opens lets a member without access to another project claim the channel and block every run of that project; member signals buffer without binding and delivery checks the member's access to the destination wait's project."
        bind_member_mail_on_backfill = "Binding a legacy channel to the sender's only editor project because member mail exists lets mail from a member without access to another project's runs claim the channel permanently and strand project-free waits; only existing waits whose run has a project decide ownership at migration."
    }
    governs = [ref.component("server"), ref.component("contracts")]
}

ael.Decision("rehearsal_is_a_fail_closed_boot_boundary") {
    title = "Rehearsal is a fail-closed OS-confined boot boundary"
    statement = "A serve --rehearsal startup flag makes the server deny every external effect that is not explicitly registered as allowed for rehearsal, confines every write and network access at the OS level to state directories inside its home, keeps repositories inside the home read-only to the sandboxed child, and reports the mode over MCP."
    description = "Introduced by r4code#65, after RCOD-77, RCOD-80, RCOD-83, RCOD-86, and RCOD-148 each found new startup paths or JS API escapes, and v14 removes host-root mounts, child-writable socket paths, and inherited environment from the boundary while keeping the Node permission model and preload as defense in depth. The flag exists only on serve, defaults off, is immutable for the process lifetime, and has no UI, RPC, settings, or MCP write action. Rehearsal runs on Linux only: the supervisor requires bubblewrap (bwrap) on PATH and launches the child with --unshare-all --die-with-parent --cap-drop ALL --new-session, an allowlisted set of read-only mounts (system /usr, /bin, /lib, and /lib64, selected /etc files, the rehearsal home, the node executable, preload, and workspace or entry script needed to run), /dev and /proc mounted and remounted read-only, fresh tmpfs over /tmp, /run, and /var/tmp, and writable binds only for <home>/userdata and <home>/tmp; the host root is never mounted, so host Unix sockets are unreachable. macOS and other platforms fail closed with a clear unsupported error to run rehearsal on Linux; no sandbox-exec profile ships and a validated macOS sandbox is a follow-up. The child environment is allowlisted: locale and terminal basics, PATH=/usr/bin:/bin, HOME and R4CODE_HOME set to the home, and TMPDIR set to its tmp; DBUS_SESSION_BUS_ADDRESS, SSH_AUTH_SOCK, cloud credentials, tokens, T3CODE_* settings, and every NODE_* variable are stripped. Before serving, the supervisor creates an abstract Unix HTTP listener and a connected Unix socket pair for the control channel and passes them as inherited file descriptors 3 and 4; it never resolves a socket path in child-writable state. The startup OS probe runs plain Node inside the same bubblewrap command without preload or permission flags: writing outside the home must fail, writing inside userdata/tmp and listening on an abstract Unix socket must succeed, a TCP connect to a supervisor listener on 127.0.0.1 must fail and deliver no connection, and a connect to a supervisor-created host Unix socket outside the home must fail with zero accepted connections; missing bubblewrap, probe failure, timeouts, or unexpected results refuse startup with a clear message. The child then runs with the Node permission model (--permission, --allow-fs-read=*, --allow-fs-write=<home>/userdata, --allow-fs-write=<home>/tmp, --allow-net) plus the preload, while the OS enforces the allowlisted read-only mounts, fresh tmpfs, and network namespace isolation independently. The child HTTP server listens only on inherited fd 3; the supervisor proxy binds the configured host:port outside the sandbox and forwards raw TCP (HTTP and WebSocket) to its abstract listener. Supervisor/child IPC uses the connected socket pair on inherited fd 4 with a preload control shim, and the supervisor exposes only the typed read-only git allowlist. When the launching serve process itself runs under a permission model without net or state-directory writes, it re-executes a clean supervisor process with NODE_* stripped instead of widening or failing in the restricted parent. Before constructing any layer or writing state, the server verifies effective process.permission grants (child, worker, addon, wasi, inspector false; fs.write true only for userdata and tmp, false for the home and ancestors; net true), no NODE_* variable present, process.execArgv exactly matching the supervisor list, the linux-bwrap OS sandbox marker, inherited HTTP fd 3 and control fd 4 env values, and the preload sentinel. The preload is defense in depth: it rejects a missing or wrong OS sandbox marker or inherited fd env before startup, canonical O_NOFOLLOW filesystem guards and synchronous mutating fs calls; a node:sqlite wrapper built with Reflect.construct in a closure, with the native class constructor removed from the prototype chain, denying ATTACH/DETACH, extension loading, and PRAGMA temp_store_directory/data_store_directory; dgram Socket construction denied; net.Server.listen allowed only on exact inherited { fd: 3 } with all path, TCP, and other-fd listeners refused and raw listen handles hidden behind a guard; outbound fetch/WebSocket/http/dns/tls/undici forbidden; and process.kill/_kill/_debugProcess/execve, os.setPriority and mkstemp refused. The parent supervisor keeps the single read-only git exception outside the sandbox with hardened config, rejects child-writable repositories/config origins/alternates/indexes/links, never accepts a socket path from the child, creates only a bounded temporary probe Unix socket outside the sandbox and git index copies inside the home, and keeps a verified probe before every start. Cost: rehearsal requires bubblewrap on Linux (the E2E CI job installs bubblewrap when missing and lifts Ubuntu 24.04's AppArmor restriction on unprivileged user namespaces), adds one sandboxed Node probe launch, an inherited-fd HTTP/control transport, and a TCP proxy, and refuses systems whose user namespaces or AppArmor policy cannot be verified instead of booting unconfined; macOS fails closed as unsupported in this version and a macOS sandbox is a separate follow-up."
    rationale = "Copying production data and turning each known side effect off is best effort, and repeated adversarial verification showed that patching JavaScript APIs in userland cannot enumerate every runtime primitive: RCOD-148 recovered the node:sqlite native class through prototypes, reached raw dgram UDP and raw TCP handles past preload patches, and used SQLite pragmas to touch files outside the grants. Moving write and network confinement to an OS sandbox makes the boundary structural: the child cannot write outside the bound state directories or reach the host network even when a runtime or native module exposes an unguarded API. The preload and Node permission model remain defense in depth and preserve the in-home effect registry, git allowlist, self-checks, and clear errors, while the startup probe that deliberately tries to write and connect outside ensures the OS layer is actually available and effective before the server starts; failing closed is better than claiming a rehearsal sandbox that the host cannot provide. The supervisor proxy and inherited-fd IPC keep HTTP, WebSocket, and control traffic working without giving the child a TCP/UDP network namespace or any child-writable socket path, the allowlisted mounts and environment remove host Unix sockets and secrets from its view, and the clean-supervisor re-exec handles hostile NODE_OPTIONS permission restrictions without weakening the child. Making the allowed set explicit and closed means a new effect is off until someone deliberately registers it as safe for rehearsal, and exposing the read-only MCP status lets agents know which effects they must not expect to work."
    rejected_alternatives = {
        userland_only_confinement = "Continuing with only the Node permission model and JS preload guards was rejected after RCOD-148: node:sqlite is not covered by the permission model and patching select APIs cannot enumerate every native class, libuv handle, or SQLite pragma, so each round moved the escape to another unpatched primitive and let the child create or modify files and network traffic outside the home."
        js_api_patching_only = "Adding one more preload patch per reported escape (the v11 process primitives, v12 sqlite/dgram/TCP handles, and future APIs) is an unwinnable whack-a-mole; the preload stays as defense in depth, while OS mounts and network namespaces enforce the invariant for any primitive the runtime exposes."
        os_sandbox_optional_fallback = "Treating the OS sandbox as best effort and falling back to preload-only when bubblewrap is missing, the platform is not Linux, or the probe fails would silently return to the known-escaped userland boundary on hosts that cannot provide it; rehearsal must fail closed with a clear error instead."
        container_only = "A container or external OS sandbox alone is not portable to the laptop, desktop, and release runbook and still cannot distinguish in-home effects such as analytics, provider probes, hooks, or outbox work from safe reads; the OS sandbox handles write/network confinement while the server's closed effect registry handles in-home effects."
        sql_and_settings_neutralisation = "Neutralising copied rows and settings feature by feature is best effort and breaks on each new worker, provider default, or background loop; RCOD-77, RCOD-80, and RCOD-83 each found another startup path, so it remains only a documented fallback."
        per_feature_rehearsal_checks = "An if-rehearsal check in each feature is allow-by-default by omission: a feature that forgets the check stays on. One closed registry plus the OS sandbox, Node permission model, and preload guard deny unregistered effects even when a caller forgets."
        effect_layer_boundaries_only = "Guarding only Effect FileSystem, ChildProcessSpawner, and HTTP clients misses raw node:fs, node:child_process, worker_threads, node-pty, node:sqlite, undici, sockets, and the ninety-five files that disable the Node builtin lint rule; the OS sandbox plus Node permission model and preload see those paths regardless of imports."
        node_permission_model_only = "The Node permission model follows symlinks for fs writes, does not restrict network transports, and does not enforce node:sqlite file paths; the OS sandbox structures writes and network, while the preload closes the remaining guarded APIs and self-checks see the exact flags."
        loopback_and_unix_allowed = "Allowing arbitrary loopback or Unix domain sockets from the child reaches the production server on the same host, peers, local text generators, and gh's Unix socket; the child has no host network namespace or outbound transports, and only its supervisor-proxied HTTP Unix socket and internal control socket are reachable."
        git_allowlist_without_config_hardening = "GIT_OPTIONAL_LOCKS=0 alone still runs core.fsmonitor, diff.external, and textconv from the production repository config; the helper forces safe -c options and flags, strips a clean environment, and rejects caller-supplied config or repository options."
        sqlite_unguarded = "Node permission model does not enforce node:sqlite file paths, and RCOD-148 recovered the native class via prototypes; the preload hides the wrapped class in a closure, rewrites prototype constructors and denies dangerous pragmas/ATTACH, while OS read-only mounts make any residual escape fail closed."
        sandbox_without_grant_self_check = "Trusting argv flags and NODE_OPTIONS lets the sandbox be widened or fail open in single-executable binaries and older runtimes; the supervisor strips every NODE_* variable, the preflight OS probe must demonstrate confinement, and the server verifies effective process.permission grants, no NODE_* variable, exact process.execArgv, linux-bwrap OS marker, inherited listener/control fd env values, and preload sentinel before any layer."
        missing_os_sandbox_warning_only = "Warning and continuing without bubblewrap when the OS sandbox is unavailable leaves the child unconfined on CI runners and developer machines; the supervisor refuses startup with a clear message instead."
        git_config_denylist = "Blacklisting known git flags misses filter drivers, log.showSignature, gpg.program, gpg.ssh.program, gpg.x509.program, signature placeholders, submodules, and future options; the helper clears every filter driver read from repo config, disables gpg.program, gpg.ssh.program, and gpg.x509.program, rejects %G format placeholders, and enforces a per-subcommand option allowlist."
        node_24_rehearsal = "Node 24 lacks --allow-net and cannot express the listener grant; rehearsal requires Node 25 or newer, refuses older runtimes clearly, and desktop Electron 44 (Node 24) neither exposes nor hosts rehearsal mode."
        ui_or_settings_toggle = "A dynamic setting or UI action makes the boundary mutable by a copied settings file or a remote client and adds a way to re-enable production behaviour; the mode is fixed at boot from the serve flag."
        feature_denylist_only = "Maintaining only a list of features to turn off drifts as features are added; the registry lists the small set allowed in rehearsal and denies every other or unknown effect."
        read_only_home_copy = "Making the whole copy read-only blocks startup migrations, welcome events, and auth or MCP sessions the operator needs to inspect it; writes inside the copy's userdata and tmp are allowed and writes outside are denied."
        copy_keeps_production_analytics_ids = "Letting the copy reuse production anonymous and environment telemetry ids attributes rehearsal activity to production and can write new identity files; rehearsal disables analytics and never reads or writes those ids for telemetry."
        outbox_worker_skips_only_known_effects = "Queuing all outbox effects through a per-type allowlist keeps a newly added effect type executable by default; unregistered effect types are denied and the worker does not execute effects in rehearsal."
        home_writable_for_child = "Granting the whole home to the child lets it write a repository config, worktree file, or symlink that the unsandboxed supervisor git later reads and executes; the OS mount binds only userdata and tmp writable, the Node grant matches, repositories stay read-only to it, and the supervisor rejects repositories inside those writable state directories."
        supervisor_copies_repo_per_request = "Copying the repository for every git request would cost O(repository size) in disk, latency, and cleanup on each status or diff, lose worktree and linked-gitdir fidelity, and risk serving stale copies; keeping the repository read-only to the child and pinning GIT_DIR/GIT_WORK_TREE gives the same isolation without per-request copies."
        writable_bootstrap_dirs_skip = "Giving the child a write grant for a missing state directory fails on Node's permission model after the directory is created; the supervisor creates userdata and tmp before spawning the child, and the server skips creating non-writable worktrees and caches in rehearsal."
        git_helper_reads_outside_with_readonly_mount = "Mounting production repositories read-only would not remove their config, filters, textconv, and submodule drivers from the unsandboxed git supervisor; keeping repositories inside the home outside the child's writable state directories plus the supervisor's non-writability check and pinned git environment gives the same guarantee without feeding child-writable files to git."
        git_diff_reuses_repository_index = "GIT_OPTIONAL_LOCKS=0 and --no-optional-locks still let git diff refresh a stat-dirty index; diff-family commands use a temporary GIT_INDEX_FILE copy inside the rehearsal home."
        realpath_nearest_existing_ancestor = "Resolving the nearest existing ancestor with realpath leaves an existing dangling symlink inside the home unresolved and lexically normalizes an absolute symlink target containing .. past a component symlink, so O_CREAT follows it outside; canonicalisation walks the target component by component with lstat and readlink and refuses any target resolving outside the writable state directories."
        host_root_readonly_mount = "Mounting the host root read-only still exposes host Unix sockets such as D-Bus, systemd user sockets, Docker, and ssh-agent to the child even when TCP and preload transport guards hold; the sandbox mounts only the allowlist needed to run Node and git and replaces /tmp, /run, and /var/tmp with fresh tmpfs, so host Unix sockets are absent."
        child_writable_socket_paths = "Rendezvousing through socket paths under <home>/tmp lets the child replace the HTTP or control socket with a symlink or forged listener and intercept proxied HTTP or git IPC traffic; the supervisor creates an abstract Unix listener and a connected socket pair and passes them as inherited fd 3 and fd 4, never resolving a child-writable path."
        inherited_environment = "Inheriting the supervisor environment exposes DBUS_SESSION_BUS_ADDRESS, SSH_AUTH_SOCK, cloud credentials, tokens, and T3CODE_* settings to the child; the child environment is allowlisted, fixes PATH and HOME, and strips secrets and every NODE_* variable."
        socket_probe_ipc_only = "Probing only TCP connect misses Unix domain sockets; the startup probe also tries to connect to a supervisor-created host Unix socket outside the home and requires that connect to fail with zero accepted connections."
        macos_best_effort_profile = "Shipping an unvalidated deprecated sandbox-exec profile or falling back to userland-only on macOS would claim a boundary that Linux CI cannot exercise; this version fails closed on macOS with a clear unsupported error and tracks a separately validated macOS sandbox as a follow-up."
    }
    governs = [ref.component("server"), ref.component("server").config("rehearsal"), ref.component("server").state("rehearsal_policy"), ref.component("server").operation("enter_rehearsal_mode"), ref.component("server").operation("read_rehearsal_status"), ref.interface("mcp_tool_surface"), ref.invariant("rehearsal_blocks_external_effects")]
}

# ---------------------------------------------------------------------------
# Invariants: guarantees verified by the server test suites.
# ---------------------------------------------------------------------------

ael.Invariant("board_deliveries_converge_once") {
    title = "Board deliveries converge once"
    statement = "A stored board post and its deliveries converge to at most one wake per mentioned agent across resends and restarts."
    category = "consistency"
    scope = [ref.component("server")]
    description = "Implements the guarantee of board_delivery_converges_per_recipient: a post and its delivery rows are written in one transaction, only pending deliveries are retried, and wake identity makes a repeated attempt one effect (r4code#34, #38/PR #52)."
}

ael.Invariant("bot_run_window_gates_turns") {
    title = "Bot run window gates turns"
    statement = "A bot thread starts a turn only while its run window is open, in its own project, and for a server-marked turn."
    category = "safety"
    scope = [ref.component("server")]
    description = "The registry refuses client turns and closes the window before a settled run leaves running; pause, archive, restart recovery, and provider continuations all consult the open run (r4code#13/PR #40)."
}

ael.Invariant("bot_answer_requires_human") {
    title = "Bot answers require a human"
    statement = "A bot run's runtime request is answered only by its mentioner's session, the owner's session, or a threadless MCP client that is neither linked nor carries a sender thread and was approved by the owner; absent or unattributable callers never count as the owner."
    category = "security"
    scope = [ref.component("server")]
    description = "The owner answer is granted only by the internal ownerAnswer option. That grant is emitted only by the owner's WebSocket session (memberAccess === undefined) and a single MCP predicate: no thread, a client present, linked !== true and no senderThread; the same predicate decides the pre-dispatch refusal on a bot run (isBotThread), so a linked or sender-thread caller emits no runtime-request.respond. The orchestrator has no link fields in the command and never derives owner from command fields, an absent requestedByMemberId, or the MCP write stamp (McpWriteProvenance or McpWriteDispatch), which reads every threadless client, linked included, as owner; its own defense is refusal by default plus positive member identity, accepting only the run's member or the ownerAnswer grant, while a missing, unattributable or mismatched identity fails closed. Agent threads are refused, and the external threadless OAuth client approved by the owner remains allowed (r4code#13, #24, #34, #40, #55)."
}

ael.Invariant("bot_management_requires_owner_attribution") {
    title = "Bot management requires owner attribution"
    statement = "Only an owner-attributed full-access caller can create, edit, or change the status of a project bot through MCP or the UI RPC, and member, unattributable, linked, and bot-run callers write nothing."
    category = "security"
    scope = [ref.component("server"), ref.component("web")]
    description = "Bot writes call ProjectBots through the owner-only administrative MCP declaration, which requires a live full-access/default caller, refuses any linked caller (including a call forwarded from a peer, as in r4code#55) and bot runs, and accepts only owner provenance (Option.none) from the dispatch edge so a member stamp, the unattributable marker, or an absent stamp fails closed. Member sessions keep read-only snapshots and runs; sidebar controls render only with the bot management permission while the server stays authoritative; the board bot section and mention flow are unchanged (r4code#83)."
}

ael.Invariant("shared_project_agent_is_confined") {
    title = "A shared project's agent is confined to its project"
    statement = "An agent session in a shared project reaches only its own project: it is refused another project, every project, a named thread of another project or with no project, a linked environment, and a missing or other-project scheduled task, cross-project project listings keep only its own project, and a bot run is confined the same way even in an unshared project and refused every project when its thread has no project, while an agent in the owner's own unshared project is left unconfined; a thread call fails closed with capability_denied when the thread or project-grant service is unavailable, when the caller thread's project cannot be read, or when a confined agent's thread has no project."
    category = "security"
    scope = [ref.component("server")]
    description = "confineSharedProjectAgent resolves the invocation context's thread, walks project and thread references at any depth in the call parameters, and refuses with capability_denied when ThreadManagementService is unavailable, when reading the caller thread's project fails or returns no project for a non-bot agent whose project grants include members, when ProjectMemberGrants is unavailable for a non-bot agent, and outside the caller's own project: in a shared project (grants present with at least one member and isSharedProject true) it refuses allProjects at any depth, another named project, another named thread or one with no project, a linked-environment call, and run_scheduled_task_now for a missing task or a task of another project, and its t3_project_list result keeps only the caller's own project; own-project calls pass through. A bot run without a project is refused every project, is confined even when its project is unshared, cannot use the tools refused to bots, and cannot point own-thread tools at another thread; an agent in the owner's own unshared project passes through unchanged. The confinement test verifies every refusal, the fail-closed service and caller-read paths, and the own-project pass-through (r4code#24, #40, #112)."
}

ael.Invariant("workflow_action_provenance_is_rechecked") {
    title = "Workflow action provenance is rechecked"
    statement = "A delegated-task question wake carries its child run's member provenance or the unattributable marker, a workflow resume or signal records the acting member and refuses unattributable, unreadable, or linked callers, and a buffered signal's stored member is revalidated before delivery."
    category = "security"
    scope = [ref.component("server")]
    description = "The DelegatedTaskQuestionReactor copies a readable child run's requestedByMemberId, takes owner absence only from a readable owner-started child run, and stamps the unattributable marker when the child run, node, or projection cannot be resolved; workflow resume and signal accept only a positive owner or member attribution, require ProjectMemberGrants and editor access for a member caller checked with memberMayRunProject on the destination run's project or at least one editor grant when the run has no project, persist the acting member in workflow_runs.resumed_by_member_id or workflow_waits.sender_json without changing the run's initiating provenance or sealing a legacy run for a member, and recheck a buffered signal's stored member with that destination predicate on both delivery paths before waking the wait, discarding it with a logged reason when membership no longer holds (r4code#72)."
}

ael.Invariant("workflow_channel_belongs_to_one_project") {
    title = "Workflow channel belongs to one project"
    statement = "A workflow channel never spans projects through waits, channel signals, step signals, or signalAll, and legacy multi-project channels fail closed while waits or live mail remain and release once empty without deleting existing data."
    category = "consistency"
    scope = [ref.component("server")]
    description = "workflow_channels stores one project or a conflict row per (workflow, channel). waitOpened and waitReopened claim an unbound channel for the run's subject project and refuse a bound channel with another project or no project, and a conflicted channel while it has open waits or live mail, with a clear message; a refused wait fails its journaled step as held and pauses the run. channelClaim releases a conflict row to the claiming project when no open waits and no live (unexpired) channel mail remain, and returns the conflict otherwise. Channel signals check the binding before delivery or buffering: a member needs editor access to the bound project, an unbound channel refuses a multi-project member signal as ambiguous and leaves member signals unbound to buffer until a wait binds a project, and a member signal cannot release an empty conflict; step signals carry the calling run's model-sourced project through channelSender and a step signal releases an empty conflict, while owner and internal signals do not create bindings or release conflicts and conflicted channels refuse their signals and buffering. A channel wait is only delivered to a wait in the bound project or to an unbound channel's project-free wait; signalAll checks each target workflow's binding and each waiting run's project against the calling step's project and fails closed with WorkflowInputError. Migration 140 backfills single-project bindings only from waits whose run has a project and records multi-project channels as conflicts with sorted project ids, logging them at startup without deleting waits or mail; conflicted channels refuse new waits, reopens, channel signals, buffering, and signalAll while waits or live mail remain, release automatically on the next project-scoped claim once both are gone, and keep run-addressed signals and cancels working (r4code#116)."
}

ael.Invariant("workflow_answer_has_single_winner") {
    title = "Workflow answer has single winner"
    statement = "At most one claim is recorded for a workflow asking, and the asking's receipt matches only the claim in force across reopens and crash replays, so the winning session's retry succeeds without answering again."
    category = "consistency"
    scope = [ref.component("server")]
    description = "The claim compares the asking's opened_at and writes one receipt keyed by run, name, and askedAt with the session and content digest. A claimed value that fails the question codec reopens the wait with the same opened_at and clears its signal and that asking's receipt only when the wait still carries an older wake token; replaying the same reopen after a crash leaves the wait's claim and receipt untouched, while a later reopen under a fresh token clears the next rejected claim. While reopened a retry of the rejected answer is a new claim that the codec rejects again, and once another versioned answer (one with askedAt) is accepted and leaves its asking's receipt, the rejected retry fails with WorkflowInputError saying someone answered it first while the accepted one's retry succeeds, including after the asking closes. If the closed asking has no accepted claim's receipt, whether withdrawn, timed out, or won by a plain signal without askedAt, the refusal stays answered, withdrawn or timed out. Stale, late, and losing answers fail with WorkflowInputError (r4code#8/PR #35, r4code#43, r4code#68)."
}

ael.Invariant("workflow_hook_tokens_rotate") {
    title = "Workflow hook tokens rotate fail closed"
    statement = "Only a registered hook's persisted current token starts a run, and owner or revocation rotation retires the previous token immediately."
    category = "security"
    scope = [ref.component("server"), ref.component("web")]
    description = "A hook delivery reads the current token from workflow_hooks and matches it in constant time; an unknown, retired, or revoked token, including the old path after a rotation or revocation rotation and a token of a removed definition, answers the same hook_not_found and Option.none, starts no run, records no idempotency row, spends no rate limit, and never yields an owner-sealed run. Owner rotation replaces one row atomically and returns the new path; revocation of a member's access to a shared project rotates every persisted row before confirming the revocation and fails closed if rotation fails; reloads, restarts, and concurrent engines read the same row. Listing paths and rotating are owner-only through the UI RPCs, which require an owner WebSocket session with access:write, and through the MCP workflowCaller predicate under the full-access/default declaration, which returns owner only for an unlinked, sender-thread-free threadless full-access/default client (kind owner, aligned with r4code#72) and refuses member, unattributable, absent, linked, sender-thread, bot-run, and agent-thread callers including an owner run's thread (r4code#73)."
}

ael.Invariant("rehearsal_blocks_external_effects") {
    title = "Rehearsal blocks external effects and confines writes"
    statement = "Under rehearsal mode no external effect runs unless its name is explicitly registered as allowed for rehearsal, unregistered effects are denied, OS write and network confinement keeps every child write inside the userdata and tmp state directories of the server home and keeps the host network unreachable, git reads stay inside repositories inside that home outside those child-writable directories, and MCP reports the mode truthfully."
    category = "security"
    scope = [ref.component("server")]
    when = [ael.ConfigGate { config = ref.component("server").config("rehearsal"), any_of = ["on"] }]
    description = "The policy is built at boot from serve --rehearsal and is immutable; it denies the named provider, workflow, scheduled-task, webhook and hook, relay-held hook, settlement and cleanup, auto-pull and periodic fetch, analytics and telemetry, and cloud or other outbound effect families regardless of stored settings, provider overrides, or database rows. Every effect and outbox effect type is looked up in a closed registry whose absent or unregistered entry denies, so a new effect without an explicit allow stays off. The orchestration effect worker does not execute pending effects: pending provider-thread.rollback, thread-title.generate, checkpoint.capture, pending_settle_scripts, queued scheduled-task recipes including createIssue and their scheduled_task_webhook_pending rows, and queued bot runs stay untouched; provider probes do not spawn even for disabled instances, and analytics never records, flushes, or reads production telemetry identity. Structural enforcement is layered independently of feature gates. Rehearsal runs on Linux only with bubblewrap (--unshare-all, --die-with-parent, --cap-drop ALL, --new-session, allowlisted read-only mounts of system binaries/libraries, selected /etc files, home, node executable, preload, and workspace or entry script, read-only /dev and /proc, tmpfs /tmp, /run, and /var/tmp, writable binds only userdata and tmp; the host root is never mounted) and an allowlisted child environment that strips secrets, T3CODE_* settings, and every NODE_* variable; macOS fails closed with an unsupported error and no sandbox-exec profile ships. The supervisor verifies the OS sandbox at startup with a plain Node probe that must fail to write outside the home, fail to connect to an outside TCP listener, and fail to connect to a supervisor-created host Unix socket outside the home while succeeding to write inside userdata/tmp and listen on an abstract Unix socket; unavailable tools, probe failures, timeouts, or unexpected results fail closed before serving. The child runs under the OS sandbox plus Node permission model writes restricted to userdata and tmp and child/worker/addon/wasi/inspector/VFS denied, has no host network namespace, listens only on inherited HTTP listener fd 3, talks to the supervisor only over inherited control fd 4 with typed read-only git IPC, strips NODE_* variables, and re-executes a clean supervisor if the launcher itself is permission-restricted. The server verifies before any layer that effective grants, no NODE_* variable, exact process.execArgv, linux-bwrap OS sandbox marker, inherited listener/control fd env values, and preload sentinel are present, exiting without listening or writing otherwise. The preload adds defense-in-depth canonical O_NOFOLLOW filesystem guards, synchronous mutating fs calls, the sqlite wrapper without reachable native class and with ATTACH/DETACH/temp_store_directory denial, dgram Socket denial, net.Server.listen restricted to inherited fd 3 with all path, TCP, and other-fd listens refused and raw listen handles hidden, early rejection of missing or wrong OS marker/fd env, outbound transport denial, and process primitive guards; the supervisor keeps the hardened read-only git helper outside the sandbox, rejects child-writable repositories, config origins, alternates, indexes, and links, and never resolves a socket path in child-writable state. Tests cover OS probe failures including host Unix-socket connect and marker mutation, RCOD-148 sqlite/dgram/TCP/pragma repros under the real supervisor, and the existing effect registry and MCP status."
}

ael.Invariant("runtime_answer_delivery_tracked") {
    title = "Runtime answer delivery is tracked"
    statement = "A runtime request answer is recorded once and its delivery becomes applied, next_turn, or not_applied after recovery."
    category = "consistency"
    scope = [ref.component("server")]
    description = "The worker confirms delivery with the internal confirm command; startup recovery marks still-pending answers not_applied and requeues only an unread steer as next_turn without resending a native response (r4code#8/PR #35)."
}

ael.Invariant("voice_quoted_result_blocks_tasks") {
    title = "Quoted voice result blocks tasks"
    statement = "After quoted output enters a voice session, every task call is refused until the person's audio is committed."
    category = "safety"
    scope = [ref.component("server")]
    description = "OpenAiRealtimeVoice marks contamination on quoted result input and clears it only on input_audio_buffer.committed; ThreadCallService turns refusals into not_sent and never sends a task from the quoted turn or a retry (r4code#12/PR #41)."
}

ael.Invariant("thread_call_ends_once") {
    title = "Thread call ends once"
    statement = "Each thread has at most one call, and every call ends with one reason and at most one provider hangup."
    category = "safety"
    scope = [ref.component("server")]
    description = "The call slot resists concurrent starts, closing marks a call before settlement, hangup is registered once per provider call, a clean WebSocket close ends the call as provider-closed and only an abnormal socket error as provider-error, and service close stops calls still negotiating (r4code#12/PR #41, r4code#47)."
}

# ---------------------------------------------------------------------------
# States: server-owned durable rows and in-memory call and run registries.
# ---------------------------------------------------------------------------

ael.State(ref.component("server"), "board_store") {
    title = "Board store"
    statement = "Stores each project board's posts and one delivery row per mentioned recipient in the SQLite database."
    form = "store"
    persistence = "disk"
    access = "owner_only"
    concurrency = "single_owner"
    description = "Tables project_board_posts and project_board_deliveries from migration 133 (r4code#34); a post is unique by (project_id, author_id, client_post_id), deliveries keep their ordinal and status, and only a pending delivery changes status (r4code#38/PR #52)."
    preserves = [ref.invariant("board_deliveries_converge_once")]
}

ael.State(ref.component("server"), "bot_store") {
    title = "Bot store"
    statement = "Stores project bots, their runs, and their events in SQLite with versioned notes and one run per post."
    form = "store"
    persistence = "disk"
    access = "owner_only"
    concurrency = "single_owner"
    description = "Tables project_bots, project_bot_runs, and project_bot_events from migration 136 (r4code#40); notes_version guards conditional writes, UNIQUE(bot_id, post_id) admits one run per bot and post, and run rows retain their status across restarts."
    preserves = [ref.invariant("bot_run_window_gates_turns")]
}

ael.State(ref.component("server"), "bot_run_window") {
    title = "Bot run admission window"
    statement = "Tracks each bot thread's open run, its admitted message ids, and the member it acts for until the run settles, rebuilding admitted server turns after a restart."
    form = "model"
    persistence = "memory"
    access = "owner_only"
    concurrency = "single_owner"
    description = "ProjectBotRegistry holds openRuns in memory, opens a window before launch, closes it before a settled run leaves running, admits server continuations, and rebuilds each open window after a restart from the still-running run row plus the thread's server-started runs, including the run's own turn, continuations, and async answers (r4code#40, #49). A recovery that cannot read the thread shell settles the run and closes the window, and a continuation dropped because the window closed releases its request."
    preserves = [ref.invariant("bot_run_window_gates_turns")]
}

ael.State(ref.component("server"), "workflow_answer_receipts") {
    title = "Workflow answer receipts"
    statement = "Records one content digest and session for the claim in force of a workflow asking, keyed by run, wait name, and asking time."
    form = "store"
    persistence = "disk"
    access = "owner_only"
    concurrency = "single_owner"
    description = "Table workflow_answer_receipts from migration 135 (r4code#35); a same-session retry with the same canonical content matches the receipt of the claim in force, while stale, late, or losing answers write none. When a claimed value fails the question codec, a reopen under a fresh wake token clears the receipt for its asking only if the wait still carries an older token; replaying that reopen after a crash leaves the receipt of a claim made under it intact, the next claim writes its own, and a conflicting insert never replaces an existing receipt (r4code#43, r4code#68). A versioned answer leaves a receipt for its asking; a plain signal leaves none, so a closed asking won by a plain signal refuses retries as answered, withdrawn or timed out."
    preserves = [ref.invariant("workflow_answer_has_single_winner")]
}

ael.State(ref.component("server"), "workflow_channels") {
    title = "Workflow channel bindings"
    statement = "Stores each workflow channel's single project or its legacy multi-project conflict, keyed by workflow and channel."
    form = "store"
    persistence = "disk"
    access = "owner_only"
    concurrency = "single_owner"
    description = "Table workflow_channels from migration 140 (r4code#116), primary key (workflow, channel), with exactly one of project_id or conflict_json set; channelClaim inserts a binding once, returns the binding in force, and releases a conflict row to the claiming project when it has no open waits and no live mail, while other conflict rows stay in place with their sorted project ids."
    preserves = [ref.invariant("workflow_channel_belongs_to_one_project")]
}

ael.State(ref.component("server"), "workflow_hooks") {
    title = "Workflow hook tokens"
    statement = "Stores each workflow hook id's current bearer token in SQLite and replaces it atomically on owner rotation or member revocation."
    form = "store"
    persistence = "disk"
    access = "owner_only"
    concurrency = "single_owner"
    description = "Table workflow_hooks (hook_id primary key, token) from migration 110. The stored row is the source of truth for listing paths and matching deliveries; registering a hook reuses an existing row, owner rotation replaces one row, revocation rotation replaces every row in one transaction, and retired tokens are never retained. No schema migration is added by r4code#73."
    preserves = [ref.invariant("workflow_hook_tokens_rotate")]
}

ael.State(ref.component("server"), "rehearsal_policy") {
    title = "Rehearsal policy"
    statement = "Holds the immutable boot-time rehearsal flag, resolved home path, and closed external-effect registry for the lifetime of the process."
    form = "model"
    persistence = "memory"
    access = "owner_only"
    concurrency = "immutable"
    description = "Built once before startup workers and effects initialize from ServerConfig's serve --rehearsal flag, default off, and never persisted or mutated at runtime. It stores the resolved canonical baseDir home, the writable state-directory set (userdata and tmp), the configured listener endpoint, the verified effective permission grants and preload sentinel, the closed allow/deny registry of external effects and outbox effect types, the hardened per-subcommand read-only git allowlist, filter-driver overrides, and the home-only non-child-writable repository confinement and pinned git environment contract, and the read-only status projected to MCP; no settings field, RPC, or MCP call writes it (r4code#65)."
    preserves = [ref.invariant("rehearsal_blocks_external_effects")]
}

ael.State(ref.component("server"), "thread_calls") {
    title = "Active thread calls"
    statement = "Holds at most one active voice call per thread with its reconnect grace, tasks, and end reason."
    form = "model"
    persistence = "memory"
    access = "owner_only"
    concurrency = "single_owner"
    description = "The server keeps each call's provider session, sideband key, tasks, and grace timer; task following and the deletion and access watchers retry transient read or stream failures with a delay, and the service closes every remaining call on service close and never stores audio or transcripts (r4code#12/PR #41, r4code#47)."
    preserves = [ref.invariant("thread_call_ends_once"), ref.invariant("voice_quoted_result_blocks_tasks")]
}

ael.State(ref.component("server"), "notch_accessibility") {
    title = "Desktop notch Accessibility states"
    statement = "Holds connected desktop clients' reported macOS notch Accessibility states in memory, attributed to the owner or member session that reported each device."
    form = "model"
    persistence = "memory"
    access = "owner_only"
    concurrency = "single_owner"
    description = "Introduced by r4code#81. The server keeps one entry per authenticated RPC connection and reported clientId while that connection is open; each entry holds granted, not-granted, not-requested, or unknown, the observed time, and the owner or member attribution derived from the session subject. A later report replaces the entry, closing the connection removes its entries, and a restart starts empty; nothing is written to SQLite, settings, or disk. The copy is informational only: no operation gate, lock rule, decision check, or background policy reads it, and a missing or unknown entry never blocks the notch or an answer (r4code#81)."
    preserves = [ref.invariant("notch_accessibility_state_is_owner_or_member_readable")]
}

ael.State(ref.component("server"), "notch_display") {
    title = "Desktop notch display preferences"
    statement = "Holds connected desktop clients' reported and server-requested macOS notch display preference in memory for MCP reads, identity-scoped owner or member self-device writes, and live subscription updates."
    form = "model"
    persistence = "memory"
    access = "owner_only"
    concurrency = "single_owner"
    description = "Introduced by r4code#81 v7 and hardened by v8. The server keeps one entry per authenticated RPC connection and reported clientId while that connection is open; each entry holds the reported display (main or automatic), an optional pending desired display with its server-issued revision token, the observed time, and the owner or member attribution derived from the session subject. The per-device Notch client setting remains the persisted source of truth on the device; the server copy is ephemeral and never written to SQLite, settings, or disk. A revision token is <server boot id>:<counter>, where the boot id is unique per server process and the counter increases monotonically within that boot, so a token from an earlier boot never acknowledges a pending update after a restart. A later report replaces the reported value, preserves a pending desired value unless the client reports a revision token equal to the pending token or reports the desired value, and closing the connection removes its entries; a restart starts empty. Reads return desired when pending, otherwise reported, and no lock rule or answer gate reads the copy (r4code#81 v7, v8)."
    preserves = [ref.invariant("notch_display_is_owner_controlled")]
}

ael.State(ref.component("server"), "notch_settings") {
    title = "Desktop notch decision settings"
    statement = "Holds connected desktop clients' reported and server-requested macOS notch decision settings (enabled, surface, silent, expiryMinutes) in memory for MCP reads, identity-scoped owner or member self-device writes, and live subscription updates."
    form = "model"
    persistence = "memory"
    access = "owner_only"
    concurrency = "single_owner"
    description = "Introduced by r4code#117. The server keeps one entry per authenticated RPC connection and reported clientId while that connection is open; each entry holds the reported enabled, surface (notch, notifications, or both), silent, and expiryMinutes (1 to 1440) values, an optional pending desired settings object with its server-issued revision token, the observed time, and the owner or member attribution derived from the session subject. The per-device Notch decision client settings remain the persisted source of truth on the device; the server copy is ephemeral and never written to SQLite, settings, or disk. A revision token is <server boot id>:<counter>, where the boot id is unique per server process and the counter increases monotonically within that boot, so a token from an earlier boot never acknowledges a pending update after a restart. A later report replaces the reported settings, preserves a pending desired settings object unless the client reports a revision token equal to the pending token or reports settings equal to the desired settings, and closing the connection removes its entries; a restart starts empty. Reads return desired when pending, otherwise reported, and no lock rule, answer gate, or background policy reads the copy (r4code#117)."
    preserves = [ref.invariant("notch_settings_is_owner_controlled")]
}

# ---------------------------------------------------------------------------
# Operations: server boundary entry points for boards, bots, Q1, and V3 voice.
# ---------------------------------------------------------------------------

ael.Operation(ref.component("server"), "post_board") {
    title = "Post to project board"
    statement = "Accepts a board post for a project, stores it with per-recipient deliveries, and schedules pending wakes after commit."
    description = "The board post and its deliveries insert in one transaction and are idempotent by (project, author, client post id); the transport sets the author from the session or MCP caller, mentions resolve only to the project's participants, a member's chain carries requestedByMemberId, and pending deliveries run in a forked fiber after an uninterruptible commit (r4code#7/PR #34, r4code#13/PR #40)."
    reads = [ref.component("server").state("board_store")]
    writes = [ref.component("server").state("board_store")]
    pre = ["The caller is a project participant session or MCP thread, and every mentioned participant belongs to the project."]
    post = ["The post and all deliveries are durable, a repeated clientPostId returns the stored post, and pending wakes run after commit."]
    preserves = [ref.invariant("board_deliveries_converge_once")]
}

ael.Operation(ref.component("server"), "deliver_board_post") {
    title = "Deliver board post"
    statement = "Attempts each pending delivery of a stored post, records a terminal status, and converges on one wake per recipient."
    description = "Delivery retries the store and wake steps with exponential backoff, isolates recipients so one failure does not strand others, deduplicates concurrent attempts by post id, and a resend or startup with pending rows runs one follow-up pass; wake id and bot run uniqueness make a repeated attempt a single effect (r4code#38/PR #52)."
    reads = [ref.component("server").state("board_store")]
    writes = [ref.component("server").state("board_store")]
    pre = ["The post exists and has at least one pending delivery."]
    post = ["Each attempted delivery is terminal or remains pending only after a store failure, and terminal rows are never overwritten."]
    preserves = [ref.invariant("board_deliveries_converge_once")]
}

ael.Operation(ref.component("server"), "invoke_bot_run") {
    title = "Invoke a bot run"
    statement = "Queues one run for a mentioned bot when the mentioner can still run the project and starts it within the concurrency limit."
    description = "Under the bot write lock, invoke refuses archived or foreign bots, inserts at most one run per bot and post, and pumps active bots up to maxConcurrentRuns; each started run binds its thread in the registry, opens the admission window, and launches a server-started turn with the bot's instructions, notes, harness, tool overrides, and the mentioner's member id (r4code#13/PR #40)."
    reads = [ref.component("server").state("bot_store"), ref.component("server").state("bot_run_window")]
    writes = [ref.component("server").state("bot_store"), ref.component("server").state("bot_run_window")]
    pre = ["The bot belongs to the post's project and is not archived.", "A member mentioner still holds editor access."]
    post = ["A queued run exists once per bot and post, and at most maxConcurrentRuns runs are running for the bot."]
}

ael.Operation(ref.component("server"), "manage_project_bots") {
    title = "Manage project bots"
    statement = "Lists a project's bots and runs, creates and edits bots, and changes their status through the same ProjectBots service for the UI and MCP."
    description = "ProjectBots handles snapshots, create, update, and setStatus under its write lock with versioned notes, events, and archive cancellation; the owner-only RPCs and the MCP bot tools call it. Reads are allowed for project readers, while create, update, and setStatus through MCP require the owner-only administrative declaration and owner provenance, refusing members, unattributable callers, linked environments, and bot runs (r4code#83)."
    reads = [ref.component("server").state("bot_store")]
    writes = [ref.component("server").state("bot_store")]
    pre = ["Bot writes come from an owner-attributed full-access caller; reads come from a caller allowed to read the project."]
    post = ["Bot settings, status, runs, and events follow ProjectBots' lock and event rules, and an unauthorized caller leaves the store unchanged."]
    preserves = [ref.invariant("bot_management_requires_owner_attribution")]
}

ael.Operation(ref.component("server"), "respond_runtime_request") {
    title = "Respond to a runtime request"
    statement = "Records one answer to a pending thread request, enforces bot-run human answerers, and tracks delivery to the harness."
    description = "The orchestrator requires a pending, resumable request and one winning answer; on a bot run it also requires the open run window and either the run's member's positive identity or the internal ownerAnswer grant, refusing absent, unattributable or mismatched identities by default and never deriving owner from command fields, an absent requestedByMemberId, a link or sender thread (which the command does not carry), or the MCP write stamp. That grant is emitted only by the owner's WebSocket session (memberAccess === undefined) and one MCP predicate: no thread, a client present, linked !== true and no senderThread; the same predicate rejects a linked or sender-thread caller to a bot run before dispatch, so no runtime-request.respond is emitted. The worker confirms delivery or startup recovery marks it not_applied (r4code#8/PR #35, r4code#13/PR #40, r4code#55)."
    reads = [ref.component("server").state("bot_run_window"), ref.component("server").state("bot_store")]
    preserves = [ref.invariant("bot_answer_requires_human"), ref.invariant("runtime_answer_delivery_tracked")]
}

ael.Operation(ref.component("server"), "answer_workflow_question") {
    title = "Answer a workflow question"
    statement = "Answers the current workflow question once per asking and records a content receipt for the claim in force so its idempotent retries succeed."
    description = "A provided askedAt must match the open wait's opened_at, the answer is claimed in one update, and a receipt keyed by (run, name, askedAt) stores the session and content SHA-256 so a same-session retry of the claim in force succeeds while stale, late, or losing answers fail with WorkflowInputError. A claimed value that passes JSON Schema but fails the question codec is rejected after the claim: the wait reopens with the same opened_at and clears that asking's receipt; while reopened a retry of the rejected answer is a new claim rejected again, and once another answer is accepted the rejected retry fails with WorkflowInputError while the accepted one's retry succeeds (r4code#8/PR #35, r4code#43); a missing askedAt keeps the legacy signal path. A signal from an MCP caller carries the member stamped at the dispatch edge into the stored sender and, when the question schema carries it, into the stamped answer; an unattributable marker or a linked caller is refused before the wait is woken, and a member's provenance never seals a legacy run or becomes the owner's (r4code#72). Reopening is idempotent per fresh wake token: replaying the same reopen after a crash leaves a claim and receipt recorded under it untouched, and only a later fresh token clears the next rejected claim. After the asking closes, a rejected retry whose asking has an accepted versioned answer's receipt fails with WorkflowInputError saying someone answered it first, while a closed asking without a receipt (withdrawn, timed out, or won by a plain signal without askedAt) keeps answered, withdrawn or timed out (r4code#68)."
    writes = [ref.component("server").state("workflow_answer_receipts")]
    preserves = [ref.invariant("workflow_answer_has_single_winner"), ref.invariant("workflow_action_provenance_is_rechecked")]
}

ael.Operation(ref.component("server"), "rotate_workflow_hook") {
    title = "Rotate a workflow hook token"
    statement = "Replaces a hook's stored bearer token with a fresh secret and returns its new path, failing closed on unknown hooks or failed revocation rotations."
    description = "Explicit owner rotation validates the workflow and hook against the latest registered definitions, generates 32 random bytes as a base64url token, replaces the workflow_hooks row atomically, and returns the hook with its new path; an unknown workflow or hook changes nothing. Revocation rotation persists fresh distinct tokens for every workflow_hooks row in one transaction before a member removal or grant loss or downgrade in a shared project is confirmed; if it fails the revocation fails with grants, sessions, and pairing links unchanged. Delivery and listing resolve the persisted token each time, so retired tokens answer hook_not_found and Option.none with no run, idempotency row, rate-limit use, or owner seal. Listing paths and rotation are owner-only through the workflows.hooks and workflows.rotateHook RPCs, which require an owner WebSocket session with access:write, and through the MCP workflowCaller predicate for t3_workflow hooks and rotate_hook under the tool's full-access/default declaration, which accepts only kind owner (an unlinked, sender-thread-free threadless client, aligned with r4code#72) from a full-access/default caller; member, unattributable, absent, linked (including peer-forwarded or sender-thread), bot-run, and agent-thread callers including an owner run's thread are refused, and owner is never derived from McpWriteProvenance or the write stamp alone (r4code#73)."
    reads = [ref.component("server").state("workflow_hooks")]
    writes = [ref.component("server").state("workflow_hooks")]
    pre = ["The caller is the owner for explicit rotation of a registered hook, or a member access revocation in a shared project for automatic rotation."]
    post = ["Every retired token is rejected fail closed, the returned token is the persisted current token of its hook, and a failed revocation rotation leaves grants unchanged."]
    errors = {
        workflow_hook_not_found = "The named workflow or hook is not currently registered; no token changed."
        workflow_hook_rotation_failed = "The stored hook tokens could not be replaced; owner rotation changed nothing and member revocation fails with grants unchanged."
    }
    preserves = [ref.invariant("workflow_hook_tokens_rotate")]
}

ael.Operation(ref.component("server"), "enter_rehearsal_mode") {
    title = "Enter rehearsal mode at boot"
    statement = "Re-executes the server under a verified Linux bubblewrap OS sandbox, the Node permission model, and the preload guard with an allowlisted environment and NODE_* stripped, creates userdata and tmp before spawning, passes HTTP and control transport as inherited fds 3 and 4 instead of child-writable socket paths, grants writes only to those state directories, verifies effective grants, the Linux sandbox marker, inherited fd env, and the preload sentinel before any layer, installs the immutable policy and single-verb hardened read-only git helper confined to repositories inside the home and outside child-writable directories, and suppresses startup workers and effects."
    description = "The serve command offers the rehearsal flag and resolveServerConfig records it as a boolean on ServerConfig; every other entry point, the default command, start, desktop, or service launcher, leaves it off and no environment variable, settings field, RPC, or MCP call turns it on. When on, serve refuses to run the server in-process. Rehearsal is Linux-only: the supervisor resolves and canonicalises the baseDir home and listener endpoint without writing, checks Node is at least 25 because --allow-net is required, creates the missing canonical home, userdata, and tmp directories, resolves bubblewrap and fails closed on macOS or other platforms with an unsupported error, and builds an allowlisted child environment (locale/terminal basics, PATH=/usr/bin:/bin, HOME/R4CODE_HOME to the home, TMPDIR to its tmp, linux-bwrap OS marker, HTTP fd 3, control fd 4) that strips DBUS_SESSION_BUS_ADDRESS, SSH_AUTH_SOCK, cloud credentials, tokens, T3CODE_* settings, and every NODE_* variable. It creates an abstract Unix HTTP listener and a connected control socket pair, runs a plain-Node startup probe inside the same bubblewrap command (allowlisted read-only system dirs and selected /etc files, home, node executable, preload, and workspace/entry script; tmpfs /tmp, /run, /var/tmp; read-only /dev and /proc; writable binds only userdata and tmp; --unshare-all --die-with-parent --cap-drop ALL --new-session; never the host root) requiring an outside write, an outside TCP connect, and a connect to a supervisor-created host Unix socket outside the home to fail with zero accepted connections while inside writes and abstract Unix listen succeed, then spawns the same server entry inside bubblewrap with stdio carrying the HTTP and control fds as 3 and 4 and a Node child running with --permission, --allow-fs-read=*, --allow-fs-write=<canonical home>/userdata, --allow-fs-write=<canonical home>/tmp, --allow-net only for the copy's own inbound listener, and a preload guard loaded before application code, while withholding child_process, worker_threads, addons, WASI, FFI, inspector, and VFS permissions. Before building any layer, migrating, writing state, or binding, the child verifies its actual grants through process.permission.has: child/worker/addon/wasi/inspector false, fs.write true for each of the userdata and tmp state directories, false for the home itself and for root, its parent and its ancestors, net true, Node at least 25, no NODE_* variable present at all (including process.env.NODE_OPTIONS), process.execArgv exactly equal to the supervisor-constructed list of --permission, --allow-fs-read=*, --allow-fs-write=<canonical home>/userdata, --allow-fs-write=<canonical home>/tmp, --allow-net, and --import <preload>, the exact linux-bwrap OS sandbox marker, inherited HTTP fd 3 and control fd 4 env values, and the non-enumerable preload sentinel present; any mismatch including single-executable packaging, a marker-only launch, a hostile or extra-write-grant NODE_OPTIONS launch bypassing the supervisor, an extra execArgv flag, or Node 24 exits with a clear rehearsal error without listening or writing. The preload confines raw filesystem writes and hard links to the canonical home's userdata and tmp state directories by canonicalising every path and symlink-target component with lstat and readlink without lexical normalization, rejecting symlink loops and any existing or dangling symlink whose target resolves outside those writable directories; node:sqlite opens and backups are confined to those writable directories and ATTACH, DETACH, and extension loading are denied, and it enforces network denial at net.Socket.prototype.connect, dgram.Socket creation/send/bind, and dns lookup/resolve/reverse plus a deny-all undici dispatcher and fetch/WebSocket guards, blocking loopback, IPv6 loopback, localhost, link-local, public and Unix socket targets while allowing only the inherited listener fd 3 and control fd 4. The preload rejects a missing or wrong Linux OS sandbox marker or inherited fd env before startup, and restricts net.Server.listen to exact { fd: 3 }, refusing path, TCP, host, and other-fd listeners. The supervisor creates an abstract Unix HTTP listener and connected control socket pair, proxies the configured host:port TCP to it without ever resolving a child-writable socket path, exposes only one control-channel verb, git, over inherited fd 4 rejecting every other message, invalid cwd, oversized output, or timeout; before running git it confines cwd and the repository's canonical git dir, common dir, and worktree top-level to the canonical rehearsal home and outside the child-writable userdata and tmp state directories, refusing a cwd, linked worktree, crafted gitdir or commondir resolving outside (a bare repository inside the home is allowed), a repository inside or through a child-writable state directory, or an unconfirmable layout, using GIT_CEILING_DIRECTORIES at the home's parent during discovery and execution and pinning GIT_DIR and GIT_WORK_TREE to the checked canonical paths for discovery, filter enumeration, and execution; its helper fails closed on filter-driver enumeration spawn errors, ENOBUFS, truncation, malformed output, or config status errors, reads all configured filter drivers with git config --name-only --get-regexp '^filter\.' and overrides clean, smudge, process, and required=false for each, forces log.showSignature=false, gpg.program=/bin/false, gpg.ssh.program=/bin/false, gpg.x509.program=/bin/false, submodule.recurse=false, protocol.allow=never, core.fsmonitor=false, hooksPath=/dev/null, diff.external=, --no-optional-locks, --no-ext-diff, --no-textconv, --no-show-signature, and --ignore-submodules=all where accepted (including --no-textconv on blame and --ignore-submodules=all on status), passes a strict per-subcommand option allowlist rejecting caller config or repository flags, cat-file/grep/log execution options, describe --dirty/--broken, grep --recurse-submodules, %G signature placeholders in --format or --pretty, and branch options consuming a separate value such as --sort (consuming the next token before the listing check, with --format and --pretty consuming theirs), runs diff, diff-index, and diff-files with GIT_INDEX_FILE pointing to a temporary copy inside the home after failing closed on index lookup and refusing an index path resolving outside the home, through a dangling symlink, or in a child-writable state directory, and removes the copy afterwards, and uses a clean environment with GIT_OPTIONAL_LOCKS=0, GIT_CONFIG_NOSYSTEM=1, GIT_CONFIG_GLOBAL=/dev/null, GIT_TERMINAL_PROMPT=0, GIT_ASKPASS=/bin/false, GIT_PAGER=cat, GIT_CEILING_DIRECTORIES at the home's parent, pinned GIT_DIR/GIT_WORK_TREE, and TMPDIR=<home>/tmp inside the rehearsal home; in rehearsal startup skips creating the non-writable worktrees and caches directories. Boot then creates the closed external-effect registry and gates provider setup and overrides, bot runs, workflow execution, scheduled-task scheduler, recipes, webhook and hook routes, relay held hook wakes, settlement and cleanup workers, checkpoint capture, auto-pull and periodic fetch, analytics and telemetry identity, and every outbox effect so none executes even when copied rows or settings enable it. Pending rows stay untouched, including provider-thread.rollback, thread-title.generate, checkpoint.capture, pending_settle_scripts, scheduled_task_webhook_pending, queued recipe versions, and queued bot runs (r4code#65)."
    writes = [ref.component("server").state("rehearsal_policy")]
    pre = ["The server is starting through the serve command with the rehearsal flag; the mode is read before startup workers, provider probes, migrations, or effects initialize."]
    post = ["The sandboxed child policy is active and immutable for the process, effective grants for userdata and tmp, execArgv, absence of any NODE_*, and preload sentinel were verified before any layer, every effect not explicitly registered as allowed is suppressed, writes outside userdata and tmp (including into repositories or through existing or dangling symlinks and absolute symlink targets with ..) and unregistered processes, native addons, workers, or outbound requests including loopback and Unix sockets fail closed, only the inherited HTTP listener fd 3, inherited control fd 4, and single-verb hardened read-only git helper confined to repositories inside the home outside child-writable state directories run without rewriting repository indexes, and MCP reports rehearsal true."]
    errors = {
        rehearsal_boundary_denied = "A guarded write outside the userdata and tmp state directories (including into a repository or through an existing or dangling symlink or an absolute symlink target with ..), raw process or worker spawn, native addon load, outbound request including loopback or Unix socket, SQLite attach or outside open, git cwd or repository git dir, common dir, or worktree top-level outside the home or writable by the sandboxed child, failed filter enumeration or index lookup, or external effect is refused before it touches the outside world; the server reports the effect or boundary and leaves the target and repository index unchanged."
        rehearsal_sandbox_unavailable = "The server exits before writing or binding when Node is older than 25, process.permission grants are missing or wider than the userdata and tmp state directories and listener (including a grant for the home itself or an ancestor), any NODE_* variable (including NODE_OPTIONS) could widen or affect the sandbox, process.execArgv differs from the supervisor-constructed list, the OS sandbox marker is not linux-bwrap, inherited HTTP/control fd env values differ from 3/4, or the preload sentinel is absent; the supervisor refuses with a clear error on macOS or other non-Linux platforms, when bubblewrap is missing, or when the startup OS probe cannot confirm the outside write, TCP connect, or host Unix-socket connect denials."
    }
    preserves = [ref.invariant("rehearsal_blocks_external_effects")]
}

ael.Operation(ref.component("server"), "read_rehearsal_status") {
    title = "Read rehearsal status"
    statement = "Reports through the read-only MCP environment result whether the server booted in rehearsal mode, using the same environment-scoped read permission as environment preferences."
    description = "The real t3_environment_read MCP tool succeeds in both modes and includes a required rehearsal boolean: true only when the server booted with serve --rehearsal, false otherwise. The handler reads the immutable rehearsal policy under the existing access check that requires the credential to belong to this environment and refuses another environment's credential; there is no separate mutation tool, RPC, or UI action for the mode (r4code#65)."
    interface = ref.interface("mcp_tool_surface")
    reads = [ref.component("server").state("rehearsal_policy")]
    pre = ["The caller is a valid MCP caller for this server environment under the same read rule as t3_environment_read."]
    post = ["The result reports rehearsal truthfully as a boolean and reads no mutable setting; in rehearsal the server's other effects and writes remain governed by the active policy."]
    preserves = [ref.invariant("rehearsal_blocks_external_effects")]
}

ael.Operation(ref.component("server"), "start_thread_call") {
    title = "Start a thread call"
    statement = "Starts at most one voice call for a thread and returns the negotiated transport after selecting its voice."
    description = "It resolves nativeVoice or provisions OpenAI Realtime with the server-held OpenAI key, holds the call slot while negotiating, registers exactly one hangup after the provider identifies the call, watches the thread for deletion and member access loss with delayed retries when a read or event stream fails, and starts the 20-second reconnect grace (r4code#12/PR #41, r4code#47)."
    writes = [ref.component("server").state("thread_calls")]
    preserves = [ref.invariant("thread_call_ends_once")]
}

ael.Operation(ref.component("server"), "hangup_thread_call") {
    title = "Hang up a thread call"
    statement = "Ends a thread call once, stops its provider session when needed, and lets tasks it started keep running."
    description = "Hangup is reachable by the call's member or the owner, records reason hangup, interrupts the reconnect grace, and stops the provider call; hanging up or service close stops following tasks but never interrupts the task messages already sent (r4code#12/PR #41)."
    reads = [ref.component("server").state("thread_calls")]
    writes = [ref.component("server").state("thread_calls")]
    preserves = [ref.invariant("thread_call_ends_once")]
}

ael.Operation(ref.component("server"), "run_voice_task") {
    title = "Run a voice task"
    statement = "Turns a voice send_to_agent call into one queued caller message and follows its confirmed result."
    description = "It refuses a contaminated session or empty or oversized instruction, rechecks member access, derives command and message ids from the call and tool call ids for deduplication, sends as the caller, replies sent, orders tool calls from one consumer, and follows each task's run across transient projection read failures with backoff; it tells the voice only when the run completes, waits, fails, or stops, and marks the task failed and tells the voice if its run cannot be read after retries (r4code#12/PR #41, r4code#47)."
    reads = [ref.component("server").state("thread_calls")]
    writes = [ref.component("server").state("thread_calls")]
    preserves = [ref.invariant("voice_quoted_result_blocks_tasks")]
}

ael.Operation(ref.component("server"), "record_notch_accessibility") {
    title = "Record notch Accessibility state"
    statement = "Stores a desktop client's reported macOS notch Accessibility state in memory under its authenticated session attribution and clears it when that RPC connection closes."
    description = "The existing server.reportClientActivity RPC over t3_wire_protocol carries an optional notchAccessibility field on ClientActivityReportInput, defined in packages/contracts/src/notchAccessibility.ts and accepted under the existing orchestration read scope and member environment rule. The handler records clientId, state, observedAt, and attribution derived from the session subject (owner or member:<id>) in the server's in-memory notch_accessibility state; a new report replaces the entry, the WebSocket finalizer removes the connection's entries, and nothing is persisted. The operation is informational and no gate reads it (r4code#81)."
    writes = [ref.component("server").state("notch_accessibility")]
    preserves = [ref.invariant("notch_accessibility_state_is_owner_or_member_readable")]
}

ael.Operation(ref.component("server"), "read_notch_accessibility") {
    title = "Read notch Accessibility states"
    statement = "Returns the in-memory desktop notch Accessibility states visible to the caller through the read-only t3_notch_accessibility_read MCP tool."
    description = "The EnvironmentToolkit's t3_notch_accessibility_read MCP tool takes an optional clientId and returns devices with clientId, state, observedAt, and attribution. Because a read has no write dispatch stamp, the handler derives provenance explicitly and never takes missing or unreadable provenance as the owner: a linked client, a peer-forwarded senderThread, or a thread whose shell carries linkOrigin is refused with capability_denied even at full access; a missing shell, active run, run row, or unreadable projection and a threadless scope without a client are also refused. A readable owner run with no member stamp or a threadless owner-approved client is the owner and sees every connected desktop entry; an existing member in ProjectMemberGrants sees only entries reported by that member's sessions; an unattributable marker, removed member, or absent attribution is refused with capability_denied. The tool is read-only, never triggers the macOS Accessibility prompt, never writes state, and no operation or UI gate reads this state (r4code#81)."
    reads = [ref.component("server").state("notch_accessibility")]
    preserves = [ref.invariant("notch_accessibility_state_is_owner_or_member_readable")]
}

ael.Operation(ref.component("server"), "record_notch_display") {
    title = "Record notch display preference"
    statement = "Stores a desktop client's reported macOS notch display preference and revision acknowledgment in memory under its authenticated session attribution and clears it when that RPC connection closes."
    description = "The existing server.reportClientActivity RPC over t3_wire_protocol carries optional notchDisplay (main or automatic) and notchDisplayRevision fields on ClientActivityReportInput, accepted under the existing orchestration read scope and member environment rule; no new report RPC is added. The handler records clientId, the reported display, the acknowledged server update revision token when present, observedAt, and attribution derived from the session subject in the server notch_display state. A newer report replaces the reported value, keeps a pending desired display unless the client acknowledges the exact pending boot-scoped revision token or reports the desired value, and the WebSocket finalizer removes the connection's entries; nothing is persisted and an old token from another server boot never clears a new pending update after a restart. No lock rule or answer gate reads this state (r4code#81 v7, v8)."
    writes = [ref.component("server").state("notch_display")]
    preserves = [ref.invariant("notch_display_is_owner_controlled")]
}

ael.Operation(ref.component("server"), "read_notch_display") {
    title = "Read and subscribe to notch display preferences"
    statement = "Returns the in-memory desktop notch display preferences visible to the caller through the read-only t3_notch_display_read MCP tool and streams pending or requested display updates over subscribeNotchDisplay."
    description = "The EnvironmentToolkit's t3_notch_display_read MCP tool takes an optional clientId and returns devices with clientId, display (main or automatic), observedAt, and attribution, reporting a pending desired display while one awaits acknowledgment. It shares the explicit owner/member provenance of t3_notch_accessibility_read: linked clients, peer-forwarded senderThread calls, linked-environment threads, missing or unreadable shells, active runs, or run rows, threadless scopes without a client, removed members, unattributable markers, and absent attribution are refused with capability_denied; an owner run with no member stamp or a threadless owner-approved client sees every device while an existing member in ProjectMemberGrants sees only entries attributed to that member. The subscribeNotchDisplay WebSocket subscription requires the orchestration read scope and member environment rule, accepts a clientId, emits any pending desired display first and then live updates with a boot-scoped revision token, and filters updates so each subscribed session receives only updates attributed to its own identity (owner for an owner session, that member for a member session). The tools and subscription never trigger the Accessibility prompt and no lock rule or answer gate reads the display copy (r4code#81 v7, v8)."
    reads = [ref.component("server").state("notch_display")]
    preserves = [ref.invariant("notch_display_is_owner_controlled")]
}

ael.Operation(ref.component("server"), "set_notch_display") {
    title = "Set notch display preference"
    statement = "Changes one of the caller's own connected desktop clients' macOS notch display preference through the identity-scoped t3_notch_display_set MCP tool, validates the same main and automatic values as the UI, and pushes the update live over subscribeNotchDisplay."
    description = "The EnvironmentToolkit's t3_notch_display_set MCP tool takes an optional clientId and a required display validated by the NotchDisplayPreference contract to exactly main or automatic, matching the Settings options and the desktop contract; invalid values fail schema validation before the handler. It is declared with McpToolAccess.writes and resolves the caller with resolveNotchDeviceView, so read-only MCP clients, linked or peer-forwarded callers, linked-environment threads, bot runs refused by sharedProjectConfinement, unattributable or unreadable callers, and removed members fail with capability_denied or the read-only refusal. NotchDisplayRegistry.set scopes entries by the caller's owner or member identity, not by clientId alone: the owner changes only devices attributed to the owner and an existing member changes only devices attributed to that member. A device reported by another user, a clientId reported by more than one user (ambiguous), an unknown clientId, a caller with no own connected device, or multiple own devices without clientId fail closed with capability_denied or invalid_request without changing state. A successful call sets the pending desired display on matching caller-attributed entries, advances a server-boot-scoped revision token (<boot id>:<counter>), publishes only a caller-attributed update over subscribeNotchDisplay, and returns the resulting device; a report acknowledging the exact pending token or already matching the desired value clears the pending update, while a stale report or a token from an earlier server boot cannot overwrite it (r4code#81 v7, v8)."
    reads = [ref.component("server").state("notch_display")]
    writes = [ref.component("server").state("notch_display")]
    pre = ["The caller resolves as the owner or an existing member, is not a read-only client, linked caller, peer-forwarded caller, or bot run, and names (or has exactly one of) its own connected desktop clients.", "The display value is main or automatic."]
    post = ["Only caller-attributed desktop entries hold the requested pending desired display with a newer boot-scoped revision token and the matching subscribers receive it live; other-user, ambiguous-clientId, read-only, linked, unattributable, invalid, missing, and unknown-client calls leave the stored state unchanged, and an old-boot revision token cannot clear a pending update."]
    preserves = [ref.invariant("notch_display_is_owner_controlled")]
}

ael.Operation(ref.component("server"), "record_notch_settings") {
    title = "Record notch decision settings"
    statement = "Stores a desktop client's reported macOS notch decision settings and revision acknowledgment in memory under its authenticated session attribution and clears it when that RPC connection closes."
    description = "The existing server.reportClientActivity RPC over t3_wire_protocol carries optional notchSettings (enabled, surface, silent, expiryMinutes) and notchSettingsRevision fields on ClientActivityReportInput, accepted under the existing orchestration read scope and member environment rule; no new report RPC is added. The handler records clientId, the reported settings, the acknowledged server update revision token when present, observedAt, and attribution derived from the session subject in the server notch_settings state. A newer report replaces the reported settings, keeps a pending desired settings object unless the client acknowledges the exact pending boot-scoped revision token or reports settings equal to the desired settings, and the WebSocket finalizer removes the connection's entries; nothing is persisted and an old token from another server boot never clears a new pending update after a restart. No lock rule or answer gate reads this state (r4code#117)."
    writes = [ref.component("server").state("notch_settings")]
    preserves = [ref.invariant("notch_settings_is_owner_controlled")]
}

ael.Operation(ref.component("server"), "read_notch_settings") {
    title = "Read and subscribe to notch decision settings"
    statement = "Returns the in-memory desktop notch decision settings visible to the caller through the read-only t3_notch_settings_read MCP tool and streams pending or requested settings updates over subscribeNotchSettings."
    description = "The EnvironmentToolkit's t3_notch_settings_read MCP tool takes an optional clientId and returns devices with clientId, settings (enabled, surface, silent, expiryMinutes), observedAt, and attribution, reporting pending desired settings while one awaits acknowledgment. It shares the explicit owner/member provenance of t3_notch_accessibility_read: linked clients, peer-forwarded senderThread calls, linked-environment threads, missing or unreadable shells, active runs, or run rows, threadless scopes without a client, removed members, unattributable markers, and absent attribution are refused with capability_denied; an owner run with no member stamp or a threadless owner-approved client sees every device while an existing member in ProjectMemberGrants sees only entries attributed to that member. The subscribeNotchSettings WebSocket subscription requires the orchestration read scope and member environment rule, accepts a clientId, emits any pending desired settings first and then live updates with a boot-scoped revision token, and filters updates so each subscribed session receives only updates attributed to its own identity (owner for an owner session, that member for a member session). The tools and subscription never write state outside the identity-scoped set and no lock rule or answer gate reads the settings copy (r4code#117)."
    reads = [ref.component("server").state("notch_settings")]
    preserves = [ref.invariant("notch_settings_is_owner_controlled")]
}

ael.Operation(ref.component("server"), "set_notch_settings") {
    title = "Set notch decision settings"
    statement = "Changes one of the caller's own connected desktop clients' macOS notch decision settings through the identity-scoped t3_notch_settings_set MCP tool, validates the same enabled, surface, silent, and expiryMinutes values as Settings, and pushes the update live over subscribeNotchSettings."
    description = "The EnvironmentToolkit's t3_notch_settings_set MCP tool takes an optional clientId and a non-empty partial patch of optional enabled (boolean), surface (notch, notifications, or both), silent (boolean), and expiryMinutes (integer from 1 to 1440) values validated by the NotchDecisionSettings contract fields, matching the Settings switches, selects, and options; invalid values fail schema validation before the handler and an empty patch fails with invalid_request. It is declared with McpToolAccess.writes and resolves the caller with resolveNotchDeviceView, so read-only MCP clients, linked or peer-forwarded callers, linked-environment threads, bot runs refused by sharedProjectConfinement, unattributable or unreadable callers, and removed members fail with capability_denied or the read-only refusal. NotchSettingsRegistry.set scopes entries by the caller's owner or member identity, not by clientId alone: the owner changes only devices attributed to the owner and an existing member changes only devices attributed to that member. A device reported by another user, a clientId reported by more than one user (ambiguous), an unknown clientId, a caller with no own connected device, or multiple own devices without clientId fail closed with capability_denied or invalid_request without changing state. A successful call merges the patch onto the caller device's effective desired or reported settings, advances a server-boot-scoped revision token (<boot id>:<counter>), publishes only a caller-attributed update over subscribeNotchSettings, and returns the resulting device; a report acknowledging the exact pending token or already matching the desired settings clears the pending update, while a stale report or a token from an earlier server boot cannot overwrite it (r4code#117)."
    reads = [ref.component("server").state("notch_settings")]
    writes = [ref.component("server").state("notch_settings")]
    pre = ["The caller resolves as the owner or an existing member, is not a read-only client, linked caller, peer-forwarded caller, or bot run, and names (or has exactly one of) its own connected desktop clients.", "The patch is non-empty and every provided setting passes the same contract validation as Settings."]
    post = ["Only caller-attributed desktop entries hold the merged pending desired settings with a newer boot-scoped revision token and the matching subscribers receive it live; other-user, ambiguous-clientId, read-only, linked, unattributable, invalid, empty-patch, missing, and unknown-client calls leave the stored state unchanged, and an old-boot revision token cannot clear a pending update."]
    preserves = [ref.invariant("notch_settings_is_owner_controlled")]
}

# ---------------------------------------------------------------------------
# Anchors and verifiers for the server, persistence, and MCP contracts.
# Guide: anchor a narrow named function or class, never a const whose initializer is a whole
# implementation (for example make = Effect.gen(...)): a const's signature includes its
# initializer, so editing its body triggers drift/signature-changed.
# ---------------------------------------------------------------------------

impl.Bind(ref.interface("t3_wire_protocol")) {
    code = [
        impl.symbol("WS_METHODS", file = "packages/contracts/src/rpc.ts", purpose = "Declares every t3 WebSocket method that carries client RPCs.")
        impl.symbol("CLIENT_GUARDED_RPC_SCOPES", file = "packages/contracts/src/clientRpcPermissions.ts", purpose = "Declares the required scope checked before project-member rules.")
        impl.file("packages/contracts/src/projectBoard.ts", purpose = "Defines board participant, post, delivery, and subscription payloads.")
        impl.file("packages/contracts/src/projectBots.ts", purpose = "Defines bot, run, notes, and tool-override payloads.")
        impl.file("packages/contracts/src/workflow.ts", purpose = "Defines workflow questions and answers with askedAt.")
        impl.file("packages/contracts/src/threadCall.ts", purpose = "Defines thread call start, hangup, and event payloads.")
        impl.file("packages/contracts/src/background.ts", purpose = "Defines ClientActivityReportInput, which carries the optional notchAccessibility state report and notchDisplay preference and revision acknowledgment.")
        impl.file("packages/contracts/src/notchDisplay.ts", purpose = "Defines the main and automatic notch display preference, device, and revisioned update payloads.")
        impl.file("packages/contracts/src/notchSettings.ts", purpose = "Defines notch decision settings, devices, and revisioned update payloads.")
    ]
}

impl.Bind(ref.interface("mcp_tool_surface")) {
    code = [
        impl.symbol("Declaration", file = "apps/server/src/mcp/McpToolAccess.ts", purpose = "Declares a tool's access level and thread scope before dispatch.")
        impl.symbol("resolveAgentTools", file = "apps/server/src/mcp/resolveAgentTools.ts", purpose = "Applies project, thread, and bot tool overrides when building an agent session.")
        impl.symbol("confineSharedProjectAgent", file = "apps/server/src/mcp/sharedProjectConfinement.ts", purpose = "Confines an agent session in a shared project or bot run to its project.")
        impl.symbol("McpClientAuthenticator", file = "apps/server/src/mcp/McpHttpServer.ts", purpose = "Authenticates outside MCP clients and bounds their runtime-mode ceiling.")
    ]
}

impl.Bind(ref.interface("sqlite_persisted_schema")) {
    code = [
        impl.file("apps/server/src/persistence/Migrations/133_ProjectBoard.ts", purpose = "Adds project_board_posts and project_board_deliveries.")
        impl.file("apps/server/src/persistence/Migrations/135_WorkflowAnswerReceipts.ts", purpose = "Adds workflow_answer_receipts keyed by run, name, and askedAt.")
        impl.file("apps/server/src/persistence/Migrations/136_ProjectBots.ts", purpose = "Adds project_bots, project_bot_runs, and project_bot_events.")
        impl.file("apps/server/src/persistence/Migrations/137_WorkflowRunProvenance.ts", purpose = "Adds requested_by_member_id and owner_sealed to workflow_runs.")
        impl.file("apps/server/src/persistence/Migrations/138_ScheduledTaskProvenance.ts", purpose = "Adds requested_by_member_id and owner_sealed to scheduled_tasks.")
        impl.file("apps/server/src/persistence/Migrations/139_WorkflowActionProvenance.ts", purpose = "Adds resumed_by_member_id to workflow_runs and sender_json to workflow_waits.")
        impl.file("apps/server/src/persistence/Migrations/140_WorkflowChannelProjects.ts", purpose = "Creates workflow_channels, backfills single-project channel bindings from waits whose run has a project, and records legacy multi-project conflicts without deleting data.")
        impl.symbol("ProjectBoardRepository", file = "apps/server/src/persistence/ProjectBoard.ts", purpose = "Reads and writes board posts and deliveries transactionally.")
        impl.symbol("ProjectBotRepository", file = "apps/server/src/persistence/ProjectBots.ts", purpose = "Persists bots, versioned notes, runs, and events.")
    ]
}

impl.Bind(ref.component("server").state("board_store")) {
    code = [
        impl.file("apps/server/src/persistence/Migrations/133_ProjectBoard.ts", purpose = "Creates the board store's post and delivery tables.")
        impl.symbol("ProjectBoardRepository", file = "apps/server/src/persistence/ProjectBoard.ts", purpose = "Owns transactional board post and delivery rows.")
    ]
}

impl.Bind(ref.component("server").state("bot_store")) {
    code = [
        impl.file("apps/server/src/persistence/Migrations/136_ProjectBots.ts", purpose = "Creates the bot store's bot, run, and event tables.")
        impl.symbol("ProjectBotRepository", file = "apps/server/src/persistence/ProjectBots.ts", purpose = "Owns versioned bot rows, run rows, and events.")
    ]
}

impl.Bind(ref.component("server").state("bot_run_window")) {
    code = [
        impl.symbol("ProjectBotRegistry", file = "apps/server/src/bots/ProjectBotRegistry.ts", purpose = "Holds open bot run windows and rebuilds them from running rows.")
    ]
}

impl.Bind(ref.component("server").state("workflow_answer_receipts")) {
    code = [
        impl.file("apps/server/src/persistence/Migrations/135_WorkflowAnswerReceipts.ts", purpose = "Creates the workflow answer receipt table.")
        impl.symbol("WorkflowStore", file = "apps/server/src/workflows/WorkflowStore.ts", purpose = "Stores and reads answer receipts for retry matching.")
    ]
}

impl.Bind(ref.component("server").state("workflow_channels")) {
    code = [
        impl.file("apps/server/src/persistence/Migrations/140_WorkflowChannelProjects.ts", purpose = "Creates workflow_channels and backfills bindings from project waits and legacy conflicts.")
        impl.symbol("WorkflowStore", file = "apps/server/src/workflows/WorkflowStore.ts", purpose = "Reads, claims, and releases channel bindings inside wait and signal transactions and lists conflicts.")
        impl.file("apps/server/src/workflows/WorkflowChannels.ts", purpose = "Defines channel bindings, senders, row decoding, and clear refusal messages.")
    ]
}

impl.Bind(ref.component("server").state("workflow_hooks")) {
    code = [
        impl.file("apps/server/src/persistence/Migrations/110_Workflows.ts", purpose = "Creates the workflow_hooks table that stores each hook id's current bearer token.")
        impl.symbol("WorkflowHookTokens", file = "apps/server/src/workflows/WorkflowHookTokens.ts", purpose = "Owns reading, ensuring, replacing, and transactionally rotating persisted hook token rows.")
    ]
}

impl.Bind(ref.component("server").state("thread_calls")) {
    code = [
        impl.symbol("ThreadCallService", file = "apps/server/src/threadCall/ThreadCallService.ts", purpose = "Holds active call entries, grace timers, tasks, and shutdown cleanup.")
    ]
}

impl.Bind(ref.component("server").operation("post_board")) {
    code = [
        impl.symbol("ProjectBoard", file = "apps/server/src/board/ProjectBoard.ts", purpose = "Stores a board post with deliveries and schedules pending wakes after commit.")
    ]
}

impl.Bind(ref.component("server").operation("deliver_board_post")) {
    code = [
        impl.symbol("deliverBoardPost", file = "apps/server/src/board/ProjectBoard.ts", purpose = "Runs per-recipient delivery retries and per-post serialization.")
    ]
}

impl.Bind(ref.component("server").operation("invoke_bot_run")) {
    code = [
        impl.symbol("ProjectBots", file = "apps/server/src/bots/ProjectBots.ts", purpose = "Queues one bot run per post and starts active runs within the concurrency limit.")
    ]
}

impl.Bind(ref.component("server").operation("respond_runtime_request")) {
    code = [
        impl.symbol("OrchestratorV2", file = "apps/server/src/orchestration-v2/Orchestrator.ts", purpose = "Records one runtime answer, checks bot human-answer rules, and tracks delivery.")
    ]
}

impl.Bind(ref.component("server").operation("answer_workflow_question")) {
    code = [
        impl.symbol("Workflows", file = "apps/server/src/workflows/Workflows.ts", purpose = "Exposes workflow answers to web, desktop, and notch clients.")
        impl.symbol("WorkflowStore", file = "apps/server/src/workflows/WorkflowStore.ts", purpose = "Claims a wait once and writes its answer receipt.")
    ]
}

impl.Bind(ref.component("server").operation("rotate_workflow_hook")) {
    code = [
        impl.symbol("Workflows", file = "apps/server/src/workflows/Workflows.ts", purpose = "Exposes owner hook listing and rotation and maps unknown hooks and failed rotations to errors.")
        impl.symbol("WorkflowHookTokens", file = "apps/server/src/workflows/WorkflowHookTokens.ts", purpose = "Reads and replaces the persisted current token, including the atomic rotation of every row.")
        impl.symbol("ProjectMembersAdmin", file = "apps/server/src/auth/ProjectMembers.ts", purpose = "Rotates every persisted hook token before confirming member removal, grant loss, or a downgrade in a shared project.")
        impl.file("apps/server/src/workflows/WorkflowEngine.ts", purpose = "Resolves hook tokens from the store on listing and every delivery, matches deliveries in constant time, and rotates owner and revocation tokens.")
        impl.file("apps/server/src/mcp/toolkits/workflow/handlers.ts", purpose = "Applies the shared workflowCaller owner predicate to t3_workflow hooks and rotate_hook.")
        impl.file("apps/server/src/ws.ts", purpose = "Serves workflows.hooks and workflows.rotateHook under the owner access:write scope.")
    ]
}

impl.Bind(ref.component("server").config("rehearsal")) {
    code = [
        impl.file("apps/server/src/cli/server.ts", purpose = "Declares the serve-only --rehearsal startup flag and wires it into server configuration.")
        impl.file("apps/server/src/cli/config.ts", purpose = "Parses the rehearsal flag and keeps it off for every non-serve entry point.")
        impl.file("apps/server/src/config.ts", purpose = "Carries the immutable rehearsal boolean on ServerConfig and defaults it off.")
    ]
}

impl.Bind(ref.component("server").state("rehearsal_policy")) {
    code = [
        impl.file("apps/server/src/server.ts", purpose = "Builds the boot policy and installs the sandboxed runtime layers and disabled startup effects.")
        impl.file("apps/server/src/serverRuntimeStartup.ts", purpose = "Skips automatic pull, startup heartbeat, and effect worker execution under the active rehearsal policy.")
        impl.file("apps/server/src/cli/server.ts", purpose = "Re-executes serve --rehearsal through the supervisor under the Node permission model before starting the server.")
        impl.file("apps/server/src/cli/config.ts", purpose = "Resolves the rehearsal flag and canonical home and listener endpoint from the serve command only.")
        impl.symbol("RehearsalPolicy", file = "apps/server/src/rehearsal/RehearsalPolicy.ts", purpose = "Declares the app-wide rehearsal policy service and active flag.")
        impl.symbol("makeRehearsalPolicy", file = "apps/server/src/rehearsal/RehearsalPolicy.ts", purpose = "Builds the immutable rehearsal policy from the flag and home, allowing only registered effects.")
    ]
}

impl.Bind(ref.component("server").operation("enter_rehearsal_mode")) {
    code = [
        impl.file("apps/server/src/cli/server.ts", purpose = "Offers the rehearsal flag on serve and starts the supervised sandboxed child before any side effect.")
        impl.file("apps/server/src/server.ts", purpose = "Applies the policy to startup layers, providers, workflows, tasks, hooks, cleanup, network, processes, and filesystem.")
        impl.file("apps/server/src/serverRuntimeStartup.ts", purpose = "Gates automatic pull, heartbeat, effect worker, and startup recovery under rehearsal.")
        impl.file("apps/server/src/orchestration-v2/EffectOutbox.ts", purpose = "Classifies every outbox effect type for rehearsal, denying unregistered or disallowed types.")
        impl.file("apps/server/src/orchestration-v2/EffectWorker.ts", purpose = "Does not execute outbox effects in rehearsal, leaving pending rows untouched.")
        impl.file("apps/server/src/scheduledTasks/webhookRoute.ts", purpose = "Refuses scheduled-task and workflow hook deliveries with 403 rehearsal_mode before body parsing, token, signature, run, idempotency, rate-limit, or owner-seal work.")
        impl.file("apps/server/src/scheduledTasks/ScheduledTaskService.ts", purpose = "Suppresses scheduler registration, due and manual runs, webhook coalescing and dispatch, GitHub recipe work, and startup rescheduling in rehearsal.")
        impl.file("apps/server/src/scheduledTasks/GitHubRecipes.ts", purpose = "Publishes nothing in rehearsal including queued createIssue and publishReview recipe versions.")
        impl.file("apps/server/src/workflows/WorkflowRuntime.ts", purpose = "Suppresses workflow execution, triggers, hooks, forge, and resume loops in rehearsal.")
        impl.file("apps/server/src/orchestration-v2/ThreadSettlementService.ts", purpose = "Suppresses settlement sweeps, pending and new settle scripts, and auto-settlement in rehearsal.")
        impl.file("apps/server/src/orchestration-v2/CheckpointCaptureService.ts", purpose = "Suppresses checkpoint capture and restore in rehearsal so pending checkpoint.capture rows stay untouched.")
        impl.file("apps/server/src/bots/ProjectBots.ts", purpose = "Suppresses bot pump and queued bot runs in rehearsal so bot overrides cannot start provider turns.")
        impl.file("apps/server/src/storageCleanup.ts", purpose = "Suppresses worktree and storage cleanup mutations in rehearsal.")
        impl.file("apps/server/src/telemetry/AnalyticsService.ts", purpose = "Makes analytics record, flush, owners, and production identity no-ops in rehearsal.")
        impl.file("apps/server/src/telemetry/Identify.ts", purpose = "Never reads or writes production telemetry identity for rehearsal analytics.")
        impl.file("apps/server/src/vcs/VcsStatusBroadcaster.ts", purpose = "Suppresses remote fetch, polling, and auto-pull in rehearsal and confines any local git read to the hardened helper.")
        impl.file("apps/server/src/vcs/VcsAutomaticFetchInterval.ts", purpose = "Disables the automatic fetch interval in rehearsal.")
        impl.file("apps/server/src/relay/HeldHooksWaker.ts", purpose = "Does not ask the relay to deliver held webhook requests in rehearsal.")
        impl.file("apps/server/src/provider/ProviderInstanceRegistryHydration.ts", purpose = "Skips provider instance hydration and project overrides in rehearsal, including disabled instances and default-enabled drivers.")
        impl.file("apps/server/src/provider/ProviderRegistry.ts", purpose = "Suppresses provider probes, version checks, and manifest or latest-version fetches in rehearsal.")
        impl.file("apps/server/src/mcp/toolkits/environment/tools.ts", purpose = "Exposes rehearsal in the read-only t3_environment_read result.")
        impl.file("apps/server/src/mcp/toolkits/environment/handlers.ts", purpose = "Returns the immutable rehearsal boolean under the environment-scoped read check.")
        impl.symbol("rehearsalSandboxNodeArgs", file = "apps/server/src/rehearsal/RehearsalSandbox.ts", purpose = "Builds the Node permission-model and preload argv for the supervised child.")
        impl.symbol("resolveRehearsalOsSandbox", file = "apps/server/src/rehearsal/RehearsalOsSandbox.ts", purpose = "Resolves Linux bubblewrap and fails closed with a clear unsupported error on macOS and other platforms.")
        impl.symbol("buildRehearsalOsSandboxCommand", file = "apps/server/src/rehearsal/RehearsalOsSandbox.ts", purpose = "Builds the Linux-only bwrap command with --unshare-all, --die-with-parent, --cap-drop ALL, --new-session, allowlisted read-only mounts, tmpfs /tmp, /run, and /var/tmp, read-only /dev and /proc, writable binds only userdata and tmp, and no host root mount.")
        impl.symbol("verifyRehearsalOsSandbox", file = "apps/server/src/rehearsal/RehearsalOsSandbox.ts", purpose = "Runs the plain-Node startup probe inside bubblewrap and requires outside writes, TCP connects, and connections to a supervisor-created host Unix socket outside the home to fail with zero accepted connections while inside writes and abstract Unix listen succeed; fails closed on missing bubblewrap, failures, or timeouts.")
        impl.symbol("rehearsalChildEnv", file = "apps/server/src/rehearsal/RehearsalSandbox.ts", purpose = "Allowlists the child environment, fixes PATH, home, and tmp, strips secrets and every NODE_* variable, and sets the linux-bwrap marker and inherited HTTP/control fd values.")
        impl.symbol("rehearsalWritableDirectories", file = "apps/server/src/rehearsal/RehearsalBoundaries.ts", purpose = "Derives the exact userdata and tmp state directories the child may write and the supervisor treats as non-repository roots.")
        impl.symbol("rehearsalSelfCheckError", file = "apps/server/src/rehearsal/RehearsalSandbox.ts", purpose = "Refuses to boot without exact grants, execArgv, linux-bwrap marker and inherited fd env, no NODE_* variables, and the preload sentinel.")
        impl.symbol("handleRehearsalSupervisorMessage", file = "apps/server/src/rehearsal/RehearsalSandbox.ts", purpose = "Serves the single read-only git IPC verb over bounded hardened git invocations confined to repositories inside the rehearsal home, validating typed git operations and rejecting legacy raw-args messages.")
        impl.symbol("runRehearsalSupervisorProcess", file = "apps/server/src/rehearsal/RehearsalSupervisorRuntime.ts", purpose = "Resolves Linux bubblewrap, creates the home and state directories, runs the startup write/TCP/host-Unix-socket probe, creates an abstract HTTP listener and control socket pair passed as inherited fds 3/4, proxies TCP to it, spawns the child inside the allowlisted bwrap sandbox, and forwards bounded git IPC.")
        impl.file("apps/server/src/rehearsal/RehearsalGitOperations.ts", purpose = "Defines typed read-only git operations, translates server argument lists into them, validates them against per-subcommand option specs and fixed formats without signature placeholders, and builds supervisor argv with --end-of-options and -- separators.")
        impl.symbol("translateRehearsalGitArgs", file = "apps/server/src/rehearsal/RehearsalGitOperations.ts", purpose = "Translates read-only git argument lists into validated typed operations and rejects unknown options, malformed arities, signature formats, and output paths.")
        impl.symbol("validateRehearsalGitOperation", file = "apps/server/src/rehearsal/RehearsalGitOperations.ts", purpose = "Validates typed git operations from the supervisor IPC against per-subcommand allowed fields, option specs, fixed formats, and operand rules.")
        impl.symbol("buildRehearsalGitOperationArgs", file = "apps/server/src/rehearsal/RehearsalGitOperations.ts", purpose = "Rebuilds supervisor git argv from a validated operation with separated revision and path operands and no --output capability.")
        impl.symbol("isAllowedRehearsalProcess", file = "apps/server/src/rehearsal/RehearsalBoundaries.ts", purpose = "Reports whether raw git arguments translate into an allowed typed read-only operation.")
        impl.symbol("buildRehearsalGitInvocation", file = "apps/server/src/rehearsal/RehearsalBoundaries.ts", purpose = "Builds hardened git argv from a typed operation and clean environment with filter, gpg, signature, submodule, textconv, ceiling-directory, separator, and pinned GIT_DIR/GIT_WORK_TREE protections.")
        impl.symbol("runRehearsalGitRead", file = "apps/server/src/rehearsal/RehearsalBoundaries.ts", purpose = "Translates server git args into typed operations sent over IPC, confines git repositories to the rehearsal home outside child-writable state directories, resolves config origins, includes, attributes, excludes, hooks, and alternates physically, fails closed on filter/index lookup, pins GIT_DIR/GIT_WORK_TREE, and runs the read-only helper with a temporary index copy for diff-family commands.")
        impl.symbol("makeRehearsalFileSystem", file = "apps/server/src/rehearsal/RehearsalBoundaries.ts", purpose = "Guards Effect filesystem writes and links with component-wise lstat/readlink canonical confinement to the userdata and tmp state directories, resolving symlink targets without lexical normalization.")
        impl.symbol("allowsRehearsalNetworkRequest", file = "apps/server/src/rehearsal/RehearsalBoundaries.ts", purpose = "Denies outbound network requests in rehearsal.")
        impl.symbol("patchFsModule", file = "apps/server/src/rehearsal-preload.mjs", purpose = "Patches raw fs sync and callback writes to refuse paths whose component-wise canonical target resolves outside userdata/tmp, opens writable descriptors with O_NOFOLLOW and tracked fds, runs callback mutations synchronously, denies symlink creation, directory and symlink renames, symlink cp sources, and process.kill.")
        impl.symbol("patchFsPromises", file = "apps/server/src/rehearsal-preload.mjs", purpose = "Patches raw fs promises writes, renames, links, copies, and opens to refuse paths whose component-wise canonical target resolves outside userdata/tmp, runs mutations synchronously without threadpool races, and denies symlink creation, directory and symlink renames, and symlink cp sources.")
        impl.symbol("assertSqliteLocation", file = "apps/server/src/rehearsal-preload.mjs", purpose = "Confines raw node:sqlite open, backup, ATTACH, DETACH, and extension loading to paths canonicalising inside userdata/tmp, rejecting dangling and absolute-dotdot symlink targets outside.")
        impl.symbol("denyNetwork", file = "apps/server/src/rehearsal-preload.mjs", purpose = "Fails closed outbound network, DNS, and WebSocket calls with the rehearsal denial error.")
    ]
}

impl.Bind(ref.component("server").operation("read_rehearsal_status")) {
    code = [
        impl.file("apps/server/src/mcp/toolkits/environment/tools.ts", purpose = "Adds the required rehearsal boolean to the t3_environment_read MCP result schema.")
        impl.file("apps/server/src/mcp/toolkits/environment/handlers.ts", purpose = "Reads the immutable rehearsal policy in t3_environment_read under the existing environment access check.")
    ]
}

impl.Bind(ref.invariant("rehearsal_blocks_external_effects")) {
    verified_by = [
        impl.file("apps/server/src/rehearsal/RehearsalPolicy.test.ts", purpose = "Covers the closed external-effect registry, explicit allows and denies including loopback, Unix sockets, SQLite, relay-held hooks, bots, recipes, and checkpoints, unknown effects denied by default, outbox effect classification, and normal-mode behaviour.")
        impl.file("apps/server/src/rehearsal/RehearsalBoundaries.test.ts", purpose = "Covers typed git operation translation and fixed format validation plus filesystem write confinement to userdata and tmp state directories, repository writes denied, existing and dangling symlink escapes, absolute symlink targets containing .. resolved component by component, hard-link sources outside or in a repository denied through Effect FileSystem, GIT_DIR/GIT_WORK_TREE pinned for helper invocations, git index outside the home refused for diff, hardened git allowlist with per-subcommand option allowlist rejecting caller -c, --exec-path, --git-dir, --work-tree, --output, --config-env, --namespace, --super-prefix, --no-index, cat-file --filters/--textconv, grep -O/--open-files-in-pager/--recurse-submodules, log --show-signature, describe --dirty/--broken, branch value-consuming options such as --sort --list and --format --list, a malicious repo with filter clean/smudge/process drivers, diff.external, textconv, core.fsmonitor, log.showSignature, gpg.program, gpg.ssh.program, and gpg.x509.program config plus a PGP-signed commit and an SSH-signed commit proving no marker runs for plain log or rejected %G format placeholders, forced log.showSignature=false, gpg.program=/bin/false, gpg.ssh.program=/bin/false, and gpg.x509.program=/bin/false, --no-textconv on blame, --ignore-submodules=all and GIT_CEILING_DIRECTORIES setup, diff leaving a stat-dirty repository index unchanged, TMPDIR inside the rehearsal home, protocol and submodule shutdown, filter driver clearing, and outbound network denial including loopback, IPv6 loopback, localhost, and Unix sockets.")
        impl.file("apps/server/src/rehearsal/RehearsalEnforcement.test.ts", purpose = "Runs a dedicated raw-API probe under the rehearsal Node permission model and preload with writes granted only to userdata and tmp and an inherited listener fd 3: raw fs writes inside userdata and tmp pass while writes to the home root and outside fail, raw node:child_process.spawn, worker thread and spawn from worker, raw fs write/rename outside the home, existing and dangling symlink escapes inside userdata through writeFileSync/openSync/Utf8Stream, an absolute symlink target containing .. resolved component by component, node:sqlite outside open, dangling symlink target open, and ATTACH, native addon load, raw fetch, new net.Socket().connect(), net.connect loopback and Unix socket, http, http2.connect, tls, dgram, dns.lookup, and WebSocket all fail while only the inherited own listener fd 3 binds (a combined raw-handle guard test); verifies exact supervisor node args with the two state-directory write grants, env allowlist stripping NODE_* and secrets and setting the linux-bwrap marker and fds, runtime rejection below Node 25, preload fail-closed without Node permission flags, marker/fd self-check rejections, and a preload child spawned with missing or non-Linux OS marker exiting before startup; self-check tests refuse missing state-directory grants, a grant for the home itself, missing net, widened execArgv, wrong OS marker, and wrong fd env.")
        impl.file("apps/server/src/rehearsal/RehearsalSupervisor.test.ts", purpose = "Covers the single-verb supervisor IPC protocol rejecting non-git messages, legacy raw-args messages, malformed messages and nonexistent cwd, enforcing output size and timeout bounds, physically canonicalizing include/includeIf/attributes/excludes/hooks/alternates paths including symlink races, and confining git to repositories inside the rehearsal home outside child-writable state directories: outside repositories, linked worktrees, crafted gitdir/common-dir escapes, worktrees writable by the child, core.worktree outside or in a writable state directory, and filter enumeration output above 1 MB are refused without executing config or changing refs or index, inside-home reads work while writes, branch --sort/--format escapes, and symbolic-ref writes are denied, and status ignores submodule filters. Also covers Linux-only fail-closed platform refusal for Darwin and win32, bubblewrap command assertions (--cap-drop ALL, --remount-ro /proc, --new-session, tmpfs /tmp /run /var/tmp, no host root mount), a runtime probe failure rejecting before child spawn (killing removal of verifyRehearsalOsSandbox), and a Unix-socket probe escape where a fake preload allows Unix listen but blocks TCP/write and the runtime still rejects when the probe can connect to the supervisor-created host Unix socket outside the home.")
        impl.file("apps/server/src/rehearsal/RehearsalHooks.test.ts", purpose = "Covers the scheduled-task webhook route and workflow hook route refusing with 403 rehearsal_mode before relay proof, body work, signature, token, run, idempotency, or rate-limit handling, and relay held hook wake suppression in rehearsal.")
        impl.file("apps/server/src/rehearsal/RehearsalMcpStatus.test.ts", purpose = "Covers the real t3_environment_read MCP result reporting rehearsal true in rehearsal and false in normal mode under the environment-scoped read check.")
        impl.file("scripts/e2e/rehearsal-server.spec.ts", purpose = "Starts the built server with serve --rehearsal under a hostile NODE_OPTIONS, seeds RCOD-77/80/83 states (queued createIssue recipe with scheduled_task_webhook_pending, pending settle script writing a marker in a production worktree, queued bot run with project provider override, pending checkpoint.capture row), verifies rows stay intact with no marker, refs, spawns, or probes, hook refusal 403, write confinement via RPC, rehearsal visible through MCP, git IPC confined to repositories inside the rehearsal home (outside writes and reads rejected with refs and index unchanged, inside reads allowed, branch --sort/--format and symbolic-ref writes denied, output still bounded, and a sandboxed child alternating repository config filter settings during git IPC has every write denied and no filter script executed), covers refusal of launches missing the OS marker or inherited fds, and that direct unsandboxed child launches (no permission flags, widened NODE_OPTIONS grants, missing preload, missing net permission, and an extra NODE_OPTIONS write grant to another directory on otherwise exact supervised flags without the supervisor) exit without listening or writing.")
    ]
}

impl.Bind(ref.component("server").operation("start_thread_call")) {
    code = [
        impl.symbol("ThreadCallService", file = "apps/server/src/threadCall/ThreadCallService.ts", purpose = "Negotiates at most one call per thread and registers its hangup.")
    ]
}

impl.Bind(ref.component("server").operation("hangup_thread_call")) {
    code = [
        impl.symbol("ThreadCallService", file = "apps/server/src/threadCall/ThreadCallService.ts", purpose = "Ends a call once without stopping its already-sent task messages.")
    ]
}

impl.Bind(ref.component("server").operation("run_voice_task")) {
    code = [
        impl.symbol("ThreadCallService", file = "apps/server/src/threadCall/ThreadCallService.ts", purpose = "Turns send_to_agent calls into queued caller messages and follows their confirmed results.")
        impl.symbol("OpenAiRealtimeVoice", file = "apps/server/src/threadCall/OpenAiRealtimeVoice.ts", purpose = "Owns the provider sideband, quoted result framing, and contamination state.")
    ]
}

impl.Bind(ref.component("server").operation("record_notch_accessibility")) {
    code = [
        impl.file("apps/server/src/ws.ts", purpose = "Records the optional notchAccessibility activity report and clears it with the RPC connection.")
        impl.file("packages/contracts/src/background.ts", purpose = "Carries the optional notchAccessibility field on ClientActivityReportInput.")
    ]
}

impl.Bind(ref.component("server").operation("read_notch_accessibility")) {
    code = [
        impl.file("apps/server/src/mcp/toolkits/environment/tools.ts", purpose = "Declares the read-only t3_notch_accessibility_read MCP tool in EnvironmentToolkit.")
        impl.file("apps/server/src/mcp/toolkits/environment/handlers.ts", purpose = "Enforces owner/member/unattributable scope for t3_notch_accessibility_read and returns the in-memory device states.")
    ]
}

impl.Bind(ref.component("server").state("notch_display")) {
    code = [
        impl.symbol("NotchDisplayRegistry", file = "apps/server/src/notch/NotchDisplayRegistry.ts", purpose = "Keeps reported and desired notch display preferences in memory per connection with identity-scoped writes, boot-scoped revision tokens, and identity-filtered live updates.")
    ]
}

impl.Bind(ref.component("server").state("notch_settings")) {
    code = [
        impl.symbol("NotchSettingsRegistry", file = "apps/server/src/notch/NotchSettingsRegistry.ts", purpose = "Keeps reported and desired notch decision settings in memory per connection with identity-scoped partial-patch writes, boot-scoped revision tokens, and identity-filtered live updates.")
    ]
}

impl.Bind(ref.component("server").operation("record_notch_settings")) {
    code = [
        impl.file("apps/server/src/ws.ts", purpose = "Records the optional notchSettings and notchSettingsRevision activity report and clears them with the RPC connection.")
        impl.file("packages/contracts/src/background.ts", purpose = "Carries the optional notchSettings and notchSettingsRevision fields on ClientActivityReportInput.")
        impl.file("apps/server/src/notch/NotchSettingsRegistry.ts", purpose = "Keeps the reported settings and pending desired update with exact boot-scoped revision token acknowledgment.")
    ]
}

impl.Bind(ref.component("server").operation("read_notch_settings")) {
    code = [
        impl.file("apps/server/src/mcp/toolkits/environment/tools.ts", purpose = "Declares the read-only t3_notch_settings_read MCP tool in EnvironmentToolkit.")
        impl.file("apps/server/src/mcp/toolkits/environment/handlers.ts", purpose = "Enforces owner/member/unattributable scope for t3_notch_settings_read and returns the in-memory decision settings.")
        impl.file("apps/server/src/ws.ts", purpose = "Serves the subscribeNotchSettings stream filtered by owner or member attribution.")
        impl.file("packages/contracts/src/rpc.ts", purpose = "Declares the subscribeNotchSettings RPC payload and revisioned update event.")
    ]
}

impl.Bind(ref.component("server").operation("set_notch_settings")) {
    code = [
        impl.file("apps/server/src/mcp/toolkits/environment/tools.ts", purpose = "Declares the identity-scoped t3_notch_settings_set MCP tool with Settings contract validation.")
        impl.file("apps/server/src/mcp/toolkits/environment/handlers.ts", purpose = "Resolves owner or member attribution and writes only the caller's own devices through NotchSettingsRegistry.")
        impl.file("apps/server/src/notch/NotchSettingsRegistry.ts", purpose = "Scopes writes to the caller identity, refuses cross-user and ambiguous clientIds, merges the partial patch into the desired settings with a boot-scoped revision token, and publishes caller-attributed live updates.")
        impl.file("apps/server/src/ws.ts", purpose = "Delivers notch settings updates filtered to the subscribed session's own identity over subscribeNotchSettings.")
        impl.file("apps/server/src/mcp/sharedProjectConfinement.ts", purpose = "Refuses t3_notch_settings_set to bot runs.")
        impl.file("apps/server/src/mcp/McpHttpServer.ts", purpose = "Provides NotchSettingsRegistry to the environment MCP toolkit.")
        impl.file("apps/server/src/server.ts", purpose = "Provides the in-memory NotchSettingsRegistry service layer.")
    ]
}

impl.Bind(ref.component("server").operation("record_notch_display")) {
    code = [
        impl.file("apps/server/src/ws.ts", purpose = "Records the optional notchDisplay preference and revision acknowledgment and clears it with the RPC connection.")
        impl.file("packages/contracts/src/background.ts", purpose = "Carries the optional notchDisplay and notchDisplayRevision fields on ClientActivityReportInput.")
        impl.file("apps/server/src/notch/NotchDisplayRegistry.ts", purpose = "Keeps the reported display and pending desired update with exact boot-scoped revision token acknowledgment.")
    ]
}

impl.Bind(ref.component("server").operation("read_notch_display")) {
    code = [
        impl.file("apps/server/src/mcp/toolkits/environment/tools.ts", purpose = "Declares the read-only t3_notch_display_read MCP tool in EnvironmentToolkit.")
        impl.file("apps/server/src/mcp/toolkits/environment/handlers.ts", purpose = "Enforces owner/member/unattributable scope for t3_notch_display_read and returns the in-memory display preferences.")
        impl.file("apps/server/src/ws.ts", purpose = "Serves the subscribeNotchDisplay stream filtered by owner or member attribution.")
        impl.file("packages/contracts/src/rpc.ts", purpose = "Declares the subscribeNotchDisplay RPC payload and revisioned update event.")
    ]
}

impl.Bind(ref.component("server").operation("set_notch_display")) {
    code = [
        impl.file("apps/server/src/mcp/toolkits/environment/tools.ts", purpose = "Declares the identity-scoped t3_notch_display_set MCP tool with main or automatic validation.")
        impl.file("apps/server/src/mcp/toolkits/environment/handlers.ts", purpose = "Resolves owner or member attribution and writes only the caller's own devices through NotchDisplayRegistry.")
        impl.file("apps/server/src/notch/NotchDisplayRegistry.ts", purpose = "Scopes writes to the caller identity, refuses cross-user and ambiguous clientIds, records the desired display with a boot-scoped revision token, and publishes caller-attributed live updates.")
        impl.file("apps/server/src/ws.ts", purpose = "Delivers notch display updates filtered to the subscribed session's own identity over subscribeNotchDisplay.")
        impl.file("apps/server/src/mcp/sharedProjectConfinement.ts", purpose = "Refuses t3_notch_display_set to bot runs.")
        impl.file("apps/server/src/mcp/McpToolAccess.ts", purpose = "Lets the write declaration carry its linked-caller refusal message and stamps caller provenance.")
    ]
}

# ---------------------------------------------------------------------------
# Interfaces: desktop bridge and the main-window to notch-panel channel.
# ---------------------------------------------------------------------------

ael.Interface("desktop_bridge_ipc") {
    title = "Desktop bridge IPC"
    statement = "Exposes privileged desktop operations to the main renderer and pushes screen-lock changes to every renderer."
    mechanism = "api"
    compatibility = "Preload bridge methods typed in packages/contracts/src/ipc.ts; privileged invocations accept only the main window's webContents, while lock broadcasts reach every renderer."
    description = "DesktopIpc rejects invocations from any sender other than the main window; the notch panel is not a trusted sender and only observes pushed lock events. It also carries the main window's notch layout, native surface state including the per-device display preference, and notch Accessibility permission queries and requests (r4code#10, #45, #81, v6)."
}

ael.Interface("notch_view_channel") {
    title = "Notch view channel"
    statement = "Shares a per-app-run token channel where the main window publishes notch views and the panel posts interactions."
    mechanism = "wire"
    compatibility = "The host passes a random per-app-run token in the notch window's #/notch?channel= query; a renderer without the token cannot join the channel."
    delivery = "The main window posts the latest view, notch layout, and panel height updates; the panel posts interactions and a ready message, and listens for pushed lock changes without calling privileged IPC."
    description = "The main window's NotchDecisionCoordinator decides views, answers, thread opening, and notifications while the native-hosted panel only draws the notch-anchored surface and reports back (r4code#10/PR #45, r4code#81)."
    rationale = "The view channel is internal to one app run: only the main window and the panel it spawned share the random token, so adding the notch layout to delivered views is an intentional internal delivery change with no external callers."
}

# ---------------------------------------------------------------------------
# Client decisions and notch guarantees.
# ---------------------------------------------------------------------------

ael.Decision("notch_panel_is_untrusted_view") {
    title = "Notch panel is an untrusted view"
    statement = "The notch panel draws views over a per-run token channel and follows pushed lock changes without privileged IPC."
    description = "Introduced by r4code#10 and implemented in PR #45 on top of r4code#8. The desktop host loads the web app's #/notch route in a transparent auxiliary window with a per-app-run channel token; the main window's NotchDecisionCoordinator owns decisions, answers, thread opening, and notifications. The panel never calls privileged desktop IPC because the bridge rejects any sender but the main window; it posts interactions and its measured height over the BroadcastChannel and only listens to pushed lock changes. Notch settings are per-device, opt-in, and cover notch, notifications, or both with silence and expiry; notifications announce and open a thread but never answer because free text cannot pick an option. r4code#81 keeps this trust boundary when the same view is hosted in a native macOS panel anchored to the notch."
    rationale = "The panel loads the web app but is not the trusted main renderer; keeping state, permission checks, and answering in the main window while a per-run token gates the view channel prevents another renderer of the same origin from posting answers or reading decision text through the panel."
    rejected_alternatives = {
        notification_reply = "Electron notification reply is free text and cannot select one of a question's options, so notifications only announce and open the thread."
        panel_calls_ipc = "Making the panel a trusted IPC caller would let any renderer of the app origin join or drive decisions; only the main window holds the channel token and calls the host."
        global_channel_name = "A fixed BroadcastChannel name lets another app-origin renderer subscribe to views or post interactions; the host mints a random token per app run."
    }
    governs = [ref.component("desktop"), ref.component("web"), ref.component("contracts")]
}

ael.Decision("notch_surface_is_native_panel") {
    title = "Notch surface is a native macOS panel"
    statement = "The macOS notch decision surface is a non-activating native panel anchored to the hardware notch cutout or a simulated notch at the top center of the selected display, rendered by the existing untrusted web view."
    description = "Introduced by r4code#81, extended by its v6 simulated-notch design. The desktop host opens the notch renderer in a frameless transparent BrowserWindow created as a macOS panel (non-activating panel style, joined to all Spaces and floating over full-screen apps) at the status-bar level instead of the screen-saver level. The macOS helper implements its behavior against public AppKit APIs, reading each display's safe-area top, auxiliary top areas, menu bar height, frame, and primary flag. R4Code is GPL-3.0-only since 57285cf (r4code#87); vorssaint-utils is GPL-3.0-or-later, so v6 may reuse its code for the helper or simulated notch only if every derived file keeps its original copyright and SPDX-License-Identifier: GPL-3.0-or-later header and adds the adaptation line required by docs/r4code/licencia.md; vorssaint brands and assets are not copied. The helper is spawned from the app bundle by absolute path, never resolved through PATH; if it is missing, exits non-zero, times out, or returns malformed or incomplete output, every display is treated as having no hardware cutout and the host uses the simulated notch on the selected display or the conservative layout. The host selects one display at a time: the macOS main display by default, or a hardware-notch display first under the automatic display setting, and uses a simulated notch on any selected display without a hardware cutout, including external monitors. It centers the panel on the hardware cutout or on the simulated notch at the display's top center, and repositions or re-selects when displays change, including the built-in display disappearing when the lid closes. Collapsed and expanded bounds follow the renderer's measured surface, undrawn areas stay click-through so menu bar items stay clickable, and transitions animate from the notch. The panel still loads the web app at #/notch over the per-app-run channel and remains an untrusted view with no privileged desktop IPC. The implementation PR compares the new code against vorssaint and records that no clone remains."
    rationale = "A regular always-on-top overlay window centered on the primary display looks like a floating rectangle, covers the menu bar and status items, does not know the hardware cutout, activates like a normal window, and breaks on full-screen Spaces or outer displays; a native panel anchored with AppKit notch geometry gives the Dynamic Island behavior while reusing the tested renderer, channel, lock redaction, and Playwright coverage instead of duplicating the decision UI in SwiftUI or WKWebView. On displays without a physical cutout, the same native panel and the same renderer draw a simulated notch at the top center so external monitors behave like the built-in notched display instead of losing the decision surface."
    rejected_alternatives = {
        screen_saver_overlay = "The N1 window sits at screen-saver level as a generic window, so it floats above the menu bar instead of belonging to the notch band, activates like a normal window, ignores the physical cutout, and does not track displays or Spaces natively."
        native_swiftui_panel = "A separate Swift NSPanel with SwiftUI or WKWebView content would duplicate the decision UI, translations and accessibility or need a new bridge, would not be drivable by Playwright over Electron, and a helper process would hold its own Accessibility identity."
        copied_gpl_source = "Before r4code#115, r4code was MIT and copying vorssaint-utils GPL-3.0 code would have changed the repository license; r4code is now GPL-3.0-only and vorssaint-utils is GPL-3.0-or-later, so reused code is allowed only when every derived file keeps its original copyright and SPDX header and adds the adaptation line from docs/r4code/licencia.md, and vorssaint brands or assets are not copied."
        electron_window_only = "Changing only Electron window flags still cannot read safeAreaInsets or auxiliary top areas, so it would keep guessing the notch from the menu bar height and stay blind to the hardware cutout and external displays."
        resolve_helper_on_path = "Resolving the helper through PATH could execute an unrelated binary or a test double; the host launches only the bundled helper by absolute path and falls back to the simulated or conservative layout when it fails."
    }
    governs = [ref.component("desktop"), ref.component("native"), ref.component("web"), ref.component("contracts")]
}

ael.Decision("notch_display_selection") {
    title = "The notch picks one display and simulates the cutout there"
    statement = "On macOS the notch surface targets one display: the main display by default, with its hardware cutout when present and a simulated notch otherwise, or a hardware-notch display first when the automatic display setting is selected; the same per-device setting is readable and self-device writable through MCP and reaches the desktop live."
    description = "Introduced by r4code#81 v6 as a design change over v5 and extended by v7 to an agent-first MCP read/write path with live sync. On a display without a hardware notch (an external monitor, a Mac without a camera housing, or the fallback when the helper is unavailable) DesktopNotch anchors the same native panel at the top center of that display with a simulated notch zone 180 points wide and the menu bar tall, exposing the same layout band, panel bounds, click-through hit testing, lock redaction, Spaces behavior, and Accessibility state as the hardware cutout. The simulator applies to any display Electron reports and the helper lists without a hardware cutout, not only the primary display. Display choice is a per-device client setting named notchDisplay with two values: main (default) always uses the macOS main/menu-bar display (the primary display Electron reports, matched to the helper by display id), using its hardware cutout if it has one and a simulated notch if it does not; automatic prefers a connected display with a hardware notch (the main one among notched displays when several exist), otherwise it uses the main display. Only one panel and one decision surface exist at a time. Focus or pointer following and panels on every display are rejected so a live question never jumps between monitors or duplicates across them. With the Mac lid open, the built-in notched display is just another display reported by the helper: under main the notch follows whichever display is the macOS main display (so an external main display gets the simulated notch and the built-in hardware notch is not drawn at the same time), while under automatic the connected built-in hardware notch takes priority and the external display is used only when no notched display exists. With the lid closed, the built-in display disappears from the display list and selection falls back to the main external display with the simulated notch under both settings. When displays are added, removed, or change metrics, the host re-resolves the selected display and moves the panel or uses the fallback; when the helper is missing, fails, times out, or returns malformed output, every display is treated as not notched and selection uses the configured main/primary display with the simulated notch. The setting lives with the existing per-device Notch settings in the web client, is forwarded to the desktop host in the existing notch panel state, and keeps the public DesktopNotch service interface unchanged. v7 adds MCP read/write parity without persisting a server copy and v8 scopes writes to the caller's identity and makes revisions survive restarts: the web client sends the current display and the last applied server update revision token as optional fields of server.reportClientActivity, and the server keeps an in-memory notch_display state for connected clients. t3_notch_display_read returns the devices the caller may see under the same owner/member provenance as t3_notch_accessibility_read; t3_notch_display_set accepts exactly main or automatic with the same validation as the Settings select, lets the owner change only owner-reported devices and an existing member change only their own devices, refuses read-only, cross-user, ambiguous clientId, linked, unattributable, invalid, missing, and unknown-client calls, and writes a pending desired display with a <boot id>:<counter> revision token so an older boot's acknowledgment never clears a new pending update. A new subscribeNotchDisplay WebSocket subscription requires the orchestration read scope and member environment rule, emits a client's pending desired display and then live updates, and filters updates by session identity. NotchDecisionCoordinator subscribes by clientId, applies each new revision to this device's client settings, acknowledges the revision in its next report so an older pending update cannot override a newer local choice, and forwards the preference in NotchPanelState so DesktopNotch re-resolves and repositions the selected display live. The server copy is memory-only with no SQLite schema and no lock or answer gate. The display-choice model follows vorssaint-utils (automatic, main, pointer, and all display preferences); R4Code is GPL-3.0-only since 57285cf (r4code#87) and may reuse vorssaint-utils GPL-3.0-or-later code in v6 only when every derived file keeps its original copyright and SPDX header and adds the adaptation line from docs/r4code/licencia.md, without copying brands or assets."
    rationale = "R4Code's notch surfaces a workflow decision that a person must read and answer, so it needs one predictable place rather than a moving target or duplicated panels. Following the main display by default matches the menu bar and makes an external monitor the primary surface whenever macOS considers it main, which is also what happens when a MacBook runs with the lid closed. Offering automatic as an explicit setting preserves hardware-notch priority for people who open the lid and want the built-in cutout, while the default main makes the simulated external notch visible without changing a system setting. R4Code is agent-first, so the same per-device setting must be readable and writable by agents through MCP with the UI's exact values and permissions; keeping the device setting as the persisted source of truth and the server copy as an ephemeral relay preserves per-device behavior while letting each owner or member agent change only its own devices live and letting members read only their own devices. The display-choice behavior follows vorssaint-utils; because R4Code is now GPL-3.0-only and vorssaint-utils is GPL-3.0-or-later, derived files carry their upstream copyright and SPDX headers while unchanged files remain original."
    rejected_alternatives = {
        pointer_or_focus_following = "Moving the notch to whichever display has the pointer or focus would relocate a live question while the person reaches for it, needs continuous global focus or pointer tracking, and risks losing a decision when focus changes; the main display is stable and can be chosen in macOS display settings."
        simulated_on_every_display = "Drawing a panel on every display duplicates the decision surface, multiplies native windows and GPU work, and requires per-display channel, pointer, and answer coordination; vorssaint uses closed mirrors for its always-on island, while R4Code keeps one interactive decision surface on one selected display."
        hardware_notch_only = "Anchoring only to hardware cutouts leaves external monitors and Macs without a camera housing with no decision surface; the simulated notch uses the already tested fallback geometry at the selected display's top center."
        persist_display_on_server = "Persisting the display preference on the server or in SQLite would make a per-device display choice global; the web client keeps it with the existing per-device Notch settings and the server holds only an ephemeral in-memory copy for MCP reads, identity-scoped self-device writes, and live delivery until the desktop acknowledges the exact boot-scoped revision token."
        ui_only_display_setting = "Leaving display selection only in the Settings UI would violate the agent-first rule and make an agent unable to inspect or change the same setting with the UI's values; v7 adds t3_notch_display_read and t3_notch_display_set and v8 makes the write identity-scoped so an owner or member can change only their own device under the scoped read and self-device write permissions."
        no_display_setting = "Hard-coding the main display would remove the user's ability to keep a built-in hardware notch active when an external monitor is main, while hard-coding hardware priority would hide the simulated external notch whenever the lid is open."
    }
    governs = [ref.component("desktop"), ref.component("web"), ref.component("server"), ref.component("contracts")]
}

ael.Decision("notch_settings_mcp_parity") {
    title = "Notch decision settings have agent-first MCP parity"
    statement = "The per-device notch decision settings already in Settings (enabled, surface, silent, expiryMinutes) are readable and writable by agents through identity-scoped MCP tools with the same values and permissions as the UI, and changes reach the desktop live."
    description = "Introduced by r4code#117. The existing per-device ClientSettings notchDecisionsEnabled, notchDecisionSurface, notchDecisionSilent, and notchDecisionExpiryMinutes were only editable in NotchDecisionSettings, which violated the agent-first rule. The desktop renderer reports its current settings and applied revision token in the existing server.reportClientActivity call, the server keeps an in-memory notch_settings state per connection and clientId with owner/member attribution, and subscribeNotchSettings streams pending and live caller-attributed updates back to the coordinator. t3_notch_settings_read returns the visible devices; t3_notch_settings_set accepts any non-empty subset of enabled, surface (notch, notifications, or both), silent, and integer expiryMinutes between 1 and 1440, merges it onto the caller device's effective settings so one UI row can change without resending the rest, and applies the same identity scoping, fail-closed provenance, bot-refusal, boot-scoped revision token, exact acknowledgment, and live delivery rules as notchDisplay. The per-device client settings remain the persisted source of truth; the server copy is ephemeral and no lock or answer gate reads it."
    rationale = "The Notch settings rows are per-device UI preferences and R4Code is agent-first, so an agent must be able to inspect and change the same four values a person changes in Settings without inventing a second persisted source of truth. Reusing the notchDisplay relay model keeps every device authoritative, lets an owner or member change only devices attributed to its own identity, makes read-only, cross-user, linked, peer-forwarded, bot, unattributable, and unknown-client calls fail closed, and avoids a schema migration. A partial patch matches the one-row-at-a-time Settings UI and prevents a set of one toggle from overwriting another value changed concurrently."
    rejected_alternatives = {
        ui_only_notch_settings = "Leaving enabled, surface, silent, and expiry only in Settings would violate CREW.md's agent-first rule and leave agents unable to configure the notch decision surface with the same values as a person."
        persist_notch_settings_on_server = "Persisting these settings on the server or in SQLite would turn per-device client settings into global state and diverge from the Settings rows, which persist per device; the server holds only an ephemeral relay copy until the desktop acknowledges the boot-scoped revision token."
        four_tool_pairs = "A separate read/write tool pair per field would duplicate the identity scoping, revision, acknowledgment, and live subscription machinery four times; one read tool and one partial-patch set tool expose all four values with the same fail-closed permissions."
        full_replace_set = "Requiring all four settings on every write would make flipping one toggle overwrite concurrent changes from the Settings UI; a partial patch merges only the provided fields onto the caller device's effective settings."
        merge_into_display_tools = "Mixing the four decision settings into t3_notch_display_read and t3_notch_display_set would change contracts and signatures existing clients and tests rely on; separate notch settings tools keep the display preference contract untouched."
    }
    governs = [ref.component("server"), ref.component("web"), ref.component("contracts")]
}

ael.Decision("notch_accessibility_is_optional") {
    title = "Notch Accessibility is optional"
    statement = "Accessibility lets the notch surface read menu bar geometry to keep menu bar items clear; missing, not-granted, not-requested, or unknown permission uses the conservative notch-width layout and each state is shown clearly in settings."
    description = "Introduced by r4code#81. The native panel, notch geometry, Space and full-screen behavior, lock redaction, and answering work without Accessibility. When the desktop host is trusted for Accessibility, it reads the menu bar and status item bounds through xa11y ShellSurface to compute free side room around the notch and keep the expanded surface from covering menu bar items; when permission is not granted or unknown, the surface keeps its top band within the notch cutout, uses conservative bounds, and never blocks an answer. The permission state is granted, not-granted, not-requested, or unknown: the host persists whether it has ever requested Accessibility on this device, so trusted is granted, untrusted after a request is not-granted, untrusted without a request is not-requested, and an unreadable host state is unknown (fail closed to the conservative layout). Settings reports the state clearly, requests access with systemPreferences.isTrustedAccessibilityClient(true) and the existing macOS permission helper, and opens the Accessibility pane in System Settings. Requesting access stays a human-only desktop action per notch_accessibility_prompt_is_human_only."
    rationale = "Accessibility is not needed for AppKit notch detection, panel level, Spaces, full screen, lock state, or clicks in the panel; gating decisions on it would make an optional menu-bar clearance feature block the user. Reading menu bar item frames is the only part that uses AX, and a conservative fallback keeps the surface safe and useful when the user does not grant it."
    rejected_alternatives = {
        require_accessibility = "Requiring Accessibility to show or answer decisions would block the core flow for a permission only used to measure menu bar items."
        hide_notch_without_accessibility = "Hiding the decision surface until Accessibility is granted breaks the feature for a permission that native panel rendering and answering do not require."
        separate_accessibility_helper = "A separate executable asking for AX would show its own privacy identity instead of R4Code; the existing main-process xa11y dependency reads ShellSurface under R4Code's own grant."
        call_untrusted_denied = "Calling untrusted Accessibility denied claims a refusal the person may never have given; the host records whether a request was made and reports not-granted after one and not-requested before one, neither asserting denial."
    }
    governs = [ref.component("desktop"), ref.component("web"), ref.component("contracts")]
}

ael.Decision("notch_accessibility_prompt_is_human_only") {
    title = "Notch Accessibility prompt is human-only"
    statement = "Requesting macOS Accessibility for the notch stays a human-only desktop action; MCP exposes only the permission state so agents can report what is missing."
    description = "Introduced by r4code#81 as the Captain-approved exception to the agent-first rule: macOS Accessibility consent is a local system prompt that only a person can accept or deny, so the request stays in the desktop settings UI and no MCP tool triggers the prompt, grants trust, or writes the permission state. The desktop host reports the state (granted, not-granted, not-requested, or unknown) to the server in memory over the existing client activity report, and the read-only MCP tool t3_notch_accessibility_read exposes it under the owner/member scope defined by notch_accessibility_state_is_informational so an agent can say which permission is missing instead of claiming it is available. Answering the workflow decisions surfaced in the notch already has its MCP path through the workflow question tools, so no exception is needed there. No tool may mark the permission granted or answered."
    rationale = "Every UI action should be reachable by agents with the same permissions, but an operating-system trust prompt is not an action an agent can perform or consent to; keeping the prompt human-only while exposing the read-only state preserves the agent-first contract without letting an agent fake or bypass the person's permission decision."
    rejected_alternatives = {
        mcp_triggers_accessibility_prompt = "Calling the system Accessibility prompt from an MCP tool would let an agent trigger a privileged OS consent dialog without a person present, and macOS does not let the agent approve it."
        mcp_hides_permission_state = "Hiding the permission state would leave an agent unable to explain why the notch is in fallback mode; read-only MCP state lets it tell the person which permission is missing."
        mcp_writes_permission_state = "No tool may mark the permission granted or answered; only macOS trust and a person's action decide the state."
        mcp_blocks_decision_answers = "Treating the prompt exception as covering decision answers would remove the existing workflow question MCP path that already answers decisions with the same permissions."
    }
    governs = [ref.component("desktop"), ref.component("server"), ref.component("web"), ref.component("contracts")]
}

ael.Decision("notch_accessibility_state_is_informational") {
    title = "Notch Accessibility state is informational"
    statement = "The desktop reports macOS notch Accessibility state to server memory over t3_wire_protocol and only a scoped read-only MCP tool exposes it; no gate reads it."
    description = "Introduced by r4code#81. The state is granted, not-granted, not-requested, or unknown; untrusted after a request stays not-granted and never asserts the person refused. The desktop renderer sends it as the optional notchAccessibility field of ClientActivityReportInput through the existing server.reportClientActivity RPC on t3_wire_protocol, using the contract in packages/contracts/src/notchAccessibility.ts imported by packages/contracts/src/background.ts; no new RPC method, scope, or member rule is added. The server keeps each report in memory per authenticated RPC connection and clientId with the observed time and owner or member attribution derived from the session subject, replaces it on a later report, removes it when the connection closes, and never writes SQLite, settings, or disk. The read-only MCP tool t3_notch_accessibility_read takes an optional clientId and returns devices with clientId, state, observedAt, and attribution. Because t3_notch_accessibility_read is a read, it gets no write dispatch stamp, so its handler derives provenance explicitly and never takes missing or unreadable provenance as the owner: a linked client, a peer-forwarded senderThread, or a thread whose shell carries linkOrigin is refused with capability_denied even at full access; a missing shell, active run, run row, or unreadable projection and a threadless scope without a client are refused too. Only a readable owner run with no member stamp or a threadless owner-approved client is the owner and sees every device. A caller attributed to an existing member in ProjectMemberGrants sees only devices reported by that member's sessions; an unattributable marker, removed member, or absent attribution is refused with capability_denied. The state is informational only: no operation gate, lock rule, decision availability, permission fallback, background policy, or UI rendering reads the server copy, and missing or unknown state never blocks the notch or an answer. No MCP tool triggers the Accessibility prompt or writes state."
    rationale = "A remote server can have several connected desktops belonging to the owner or different members, so one ephemeral state per client/device with session attribution lets the right owner or member explain a missing permission without persisting permission claims or leaking one person's device state to another. Keeping the copy informational and reading it through the existing client activity report avoids a new wire method, scope, or state gate, while the read-only MCP tool satisfies agent-first visibility without letting an agent trigger or fake an operating-system consent prompt."
    rejected_alternatives = {
        persist_accessibility_state = "Writing the state to SQLite or settings would outlive the connection and imply a durable permission grant; the state only describes a live desktop session and disappears on disconnect or restart."
        single_global_state = "One server-wide value cannot represent several connected desktops or different owner and member devices; entries are kept per authenticated client and device."
        members_read_all_devices = "Showing one member another member's or the owner's device state leaks usage across people; a member reads only devices reported by their own sessions, while the owner reads all."
        unattributable_reads_state = "Treating an unattributable marker, unreadable run, or absent attribution as the owner would let an orphaned or relay caller read device state; attribution fails closed."
        mcp_prompt_or_state_write = "MCP tools trigger neither the macOS prompt nor state writes; a person decides system trust and the server only stores what the desktop reports."
        gate_on_accessibility_state = "Reading the server copy to allow decisions, panel rendering, or background work would turn an informational cache into a gate and could block on stale or missing data; Accessibility stays optional."
    }
    governs = [ref.component("server"), ref.component("desktop"), ref.component("web"), ref.component("contracts")]
}

ael.Invariant("notch_hides_locked_decisions") {
    title = "Notch hides locked decisions"
    statement = "While the screen is locked or its lock state is unknown, the notch and its notifications hide decision text and refuse answers."
    category = "security"
    scope = [ref.component("desktop"), ref.component("web")]
    description = "The coordinator rechecks the host lock immediately before sending an answer or opening a thread, treats an unknown lock as locked, and derives a view with null title and no available actions; the desktop host broadcasts lock changes to every renderer, reports unknown as locked, and hides or redacts the native notch panel when the lock engages (r4code#10/PR #45, r4code#81)."
}

ael.Invariant("notch_surface_clears_menu_bar") {
    title = "Notch surface clears the menu bar"
    statement = "The notch surface draws its top band within the hardware notch cutout or the simulated notch zone unless Accessibility confirms free menu bar space on a hardware cutout, keeps undrawn areas click-through, and never requires Accessibility to show or answer a decision."
    category = "consistency"
    scope = [ref.component("desktop"), ref.component("web")]
    description = "The desktop host anchors the native panel to the selected display's hardware notch cutout or, when that display has no hardware cutout, to a simulated notch zone 180 points wide centered at the top of that display with the menu bar's height. It limits the top band to the hardware cutout or simulated notch zone when Accessibility is not granted, expands a hardware cutout only with measured free side room when Accessibility is granted, keeps the simulated top band conservative, and toggles mouse pass-through for areas outside the drawn surface so menu bar items stay clickable. Missing, not-granted, not-requested, or unknown permission degrades to the conservative layout and keeps the permission state visible in settings (r4code#81 v6)."
}

ael.Invariant("notch_surface_targets_selected_display") {
    title = "Notch surface targets the selected display"
    statement = "On macOS the native notch panel uses one display at a time: the main display by default, or a hardware-notch display first under the automatic display setting, and uses a simulated notch on any selected display without a hardware cutout."
    category = "consistency"
    scope = [ref.component("desktop"), ref.component("web"), ref.component("contracts")]
    description = "Introduced by r4code#81 v6. DesktopNotch resolves one display from the desktop bridge's display preference and Electron's current displays plus the bundled helper's per-display cutout report: main uses the macOS main/menu-bar display (the primary display matched by display id) with its hardware cutout when present and a simulated notch otherwise; automatic prefers a display with a hardware notch (the main one among notched displays) and otherwise uses the main display. A selected display without a hardware cutout, including an external monitor, receives the simulated notch at its top center with a 180-point top band and the menu bar's height; coordinates stay relative to that display's frame and account for displays left of or above the primary display. Closing the lid removes the built-in display from the display list and selection falls back to the main external display with the simulated notch, while opening the lid can return selection to the built-in hardware notch under automatic or to whichever display is main under main; at most one panel exists so the hardware cutout and a simulated notch are never drawn at the same time. Display-added, display-removed, and display-metrics-changed events re-resolve the selection and move or update the panel. When the helper is missing, exits non-zero, times out, or returns malformed output, every display is treated as not having a hardware cutout and the configured display gets the simulated notch. Lock hiding and Accessibility behavior are unchanged; the owner or member can read this per-device preference through t3_notch_display_read, an owner can change it through t3_notch_display_set, and the change reaches DesktopNotch live under the permissions and acknowledgement rules of notch_display_is_owner_controlled."
}

ael.Invariant("notch_accessibility_state_is_owner_or_member_readable") {
    title = "Notch Accessibility state is scoped"
    statement = "The server keeps reported notch Accessibility states only in memory and exposes each device state only to the owner or the member who reported it, refusing unattributable callers."
    category = "security"
    scope = [ref.component("server"), ref.component("contracts")]
    description = "Introduced by r4code#81. The desktop renderer reports the state as the optional notchAccessibility field of ClientActivityReportInput over t3_wire_protocol (server.reportClientActivity), with the contract in packages/contracts/src/notchAccessibility.ts; the server derives attribution from the authenticated RPC session's owner or member subject, keeps the entry in memory keyed by that connection and clientId, removes it when the connection closes, and never persists it. The read-only MCP tool t3_notch_accessibility_read returns every device to an owner-attributed caller and only entries attributed to the caller to a member-attributed caller; an existing member in ProjectMemberGrants is required. Because a read has no write dispatch stamp, the handler derives provenance explicitly and never treats missing or unreadable provenance as the owner: linked or peer-forwarded callers, linked-environment threads, missing shell, active run, or run row, unreadable projections, and threadless scopes without a client are refused with capability_denied, as are the unattributable marker, removed member, and absent attribution. The state is informational only and no gate reads it (r4code#81)."
}

ael.Invariant("notch_display_is_owner_controlled") {
    title = "Notch display preference is identity-scoped, restarted safely, and live"
    statement = "The server keeps desktop notch display preferences only in memory, lets the owner or the reporting member read each device and change only devices attributed to its own identity through MCP with the UI's main and automatic values, uses boot-scoped revision tokens so an older boot's acknowledgment cannot clear a new pending update after a restart, and delivers changes live to the desktop without letting a stale report override a newer local choice."
    category = "security"
    scope = [ref.component("server"), ref.component("web"), ref.component("desktop"), ref.component("contracts")]
    description = "Introduced by r4code#81 v7 and hardened by v8. The desktop renderer reports its per-device notchDisplay (main or automatic) and optional applied update revision token through the existing server.reportClientActivity RPC over t3_wire_protocol; the server keeps entries in memory keyed by authenticated RPC connection and clientId with owner or member attribution derived from the session subject, removes them when the connection closes, and never persists them. t3_notch_display_read shares the explicit owner/member provenance of t3_notch_accessibility_read and returns every device to an owner-attributed caller or only that member's devices to an existing member, refusing linked, peer-forwarded, linked-thread, unattributable, unreadable, and removed-member callers with capability_denied. t3_notch_display_set is an identity-scoped write through McpToolAccess.writes and the resolved owner/member view, accepts exactly main or automatic with the same schema validation as the Settings select, lets the owner change only owner-attributed devices and an existing member only member-attributed devices of their own memberId, and refuses read-only clients, another user's device, an ambiguous clientId reported by more than one user, unknown clients, linked or peer-forwarded callers, linked-environment threads, bot runs, unattributable callers, invalid values, missing own clients, and multiple own devices without clientId without changing state. A valid write stores a pending desired display with a revision token of per-boot id plus monotonic counter and publishes only a caller-attributed update; acknowledge requires the exact pending token, so a stale token or one from an earlier server boot never clears a new pending update. subscribeNotchDisplay requires the orchestration read scope and member environment rule, emits a client's pending desired display first and then live updates, and filters updates to the subscribed session's own attribution for both owner and member sessions. NotchDecisionCoordinator subscribes for its clientId, applies the display on each new revision to this device's client settings, acknowledges the token in its next activity report so an older pending update cannot override a newer local UI choice, and forwards the preference to DesktopNotch, which re-resolves the selected display and emits the new layout live. The server copy is ephemeral and no lock rule or answer gate reads it (r4code#81 v7, v8)."
}

ael.Invariant("notch_settings_is_owner_controlled") {
    title = "Notch decision settings are identity-scoped, restarted safely, and live"
    statement = "The server keeps desktop notch decision settings only in memory, lets the owner or the reporting member read each device and change only devices attributed to its own identity through MCP with the Settings values (enabled, surface, silent, expiryMinutes), uses boot-scoped revision tokens so an older boot's acknowledgment cannot clear a new pending update after a restart, and delivers changes live to the desktop without letting a stale report override a newer local choice."
    category = "security"
    scope = [ref.component("server"), ref.component("web"), ref.component("contracts")]
    description = "Introduced by r4code#117. The desktop renderer reports its per-device enabled, surface (notch, notifications, or both), silent, and expiryMinutes (1 to 1440) settings and optional applied update revision token through the existing server.reportClientActivity RPC over t3_wire_protocol; the server keeps notch_settings in memory keyed by authenticated RPC connection and clientId with owner or member attribution derived from the session subject, removes entries when the connection closes, and never persists them. t3_notch_settings_read shares the explicit owner/member provenance of t3_notch_accessibility_read and returns every device to an owner-attributed caller or only that member's devices to an existing member, refusing linked, peer-forwarded, linked-thread, unattributable, unreadable, and removed-member callers with capability_denied. t3_notch_settings_set is an identity-scoped write through McpToolAccess.writes and the resolved owner/member view, accepts a non-empty partial patch of enabled, surface, silent, and expiryMinutes validated by the same contracts as the Settings rows, lets the owner change only owner-attributed devices and an existing member only member-attributed devices of their own memberId, and refuses read-only clients, another user's device, an ambiguous clientId reported by more than one user, unknown clients, a caller with no own device, multiple own devices without clientId, empty patches, invalid values, linked or peer-forwarded callers, linked-environment threads, bot runs, unattributable callers, and removed members without changing state. A valid write merges the patch onto the caller device's effective settings, stores a pending desired settings object with a revision token of per-boot id plus monotonic counter, and publishes only a caller-attributed update; acknowledgment requires the exact pending token, so a stale token or one from an earlier server boot never clears a new pending update. subscribeNotchSettings requires the orchestration read scope and member environment rule, emits a client's pending desired settings first and then live updates, and filters updates to the subscribed session's own attribution for both owner and member sessions. NotchDecisionCoordinator subscribes for its clientId, reports this device's current settings through server.reportClientActivity, applies each new revision to this device's client settings, acknowledges the token in its next activity report so an older pending update cannot override a newer local UI choice, and keeps the Settings rows live. The server copy is ephemeral and no lock rule or answer gate reads it (r4code#117)."
}

ael.State(ref.component("web"), "notch_decisions") {
    title = "Notch decisions"
    statement = "Holds the main window's open workflow questions and waiting thread rows shown in the notch and notification surfaces."
    form = "model"
    persistence = "memory"
    access = "owner_only"
    concurrency = "single_owner"
    description = "The coordinator keys workflow questions by environment, run, name, and askedAt and thread rows by environment and thread; it filters by per-device opt-in, expiry, and already answered keys, and hides titles and options whenever the lock is not confirmed off (r4code#10/PR #45)."
    preserves = [ref.invariant("notch_hides_locked_decisions")]
}

ael.State(ref.component("desktop"), "notch_surface") {
    title = "Native notch surface"
    statement = "Holds the selected display's notch geometry (hardware cutout or simulated notch), panel bounds, visibility, display preference, and Accessibility permission state for the macOS notch surface."
    form = "model"
    persistence = "memory"
    access = "owner_only"
    concurrency = "single_owner"
    description = "DesktopNotch selects one display using the per-device display preference carried in the existing panel state: main uses the macOS main/menu-bar display with its hardware cutout when present and a simulated notch otherwise, and automatic prefers a display with a hardware notch before the main display. The independent mac-notch helper launched from the app bundle by absolute path reports each display's cutout and menu bar geometry; when it is missing, fails, times out, or returns invalid output every display is treated as not notched and the selected display gets the simulated notch. External displays without a cutout and the main display after the lid closes both get the simulated notch at their top center; display changes re-resolve the selection, at most one panel exists, and panel bounds, expanded or collapsed state, Accessibility permission (granted, not-granted, not-requested, or unknown), and the untrusted per-run channel follow the v5 guarantees. A new notchDisplay value arriving in the existing panel state updates the held display preference live, re-resolves the selected display, updates bounds, and broadcasts the new layout to every window (r4code#81, v6, v7)."
    preserves = [ref.invariant("notch_hides_locked_decisions"), ref.invariant("notch_surface_clears_menu_bar"), ref.invariant("notch_surface_targets_selected_display"), ref.invariant("notch_display_is_owner_controlled")]
}

ael.Operation(ref.component("desktop"), "show_notch_panel") {
    title = "Show notch panel"
    statement = "Shows or hides the native macOS notch panel on the selected display and returns the per-app-run channel token to the main window."
    description = "On macOS DesktopNotch creates a frameless transparent non-activating panel joined to every Space and floating over full-screen apps at the status-bar level, anchored to the selected display's hardware notch cutout or, when that display has no hardware cutout, to a simulated notch at its top center (the bundled NSScreen helper is launched by absolute path; if it is missing, fails, times out, or returns invalid output the selected display gets the simulated notch). Selection uses the per-device display preference carried in the existing panel state: main targets the macOS main/menu-bar display and automatic prefers a display with a hardware notch, falling back to main. When a later panel state carries a new notchDisplay value, DesktopNotch updates its display preference live, re-resolves the selected display, adjusts bounds even while collapsing or hiding, and broadcasts the new layout to every window. It sizes and animates the panel from the renderer's measured surface while keeping undrawn areas click-through, moves or re-selects when displays are added, removed, or change metrics (including the lid closing), and hides or redacts it when the screen locks or the main window closes. It loads the web app at #/notch?channel=<random token>, keeps privileged bridge calls restricted to the main window, tracks Accessibility permission, and is a no-op off macOS (r4code#10/PR #45, r4code#81, v6, v7)."
    preserves = [ref.invariant("notch_hides_locked_decisions"), ref.invariant("notch_surface_clears_menu_bar"), ref.invariant("notch_surface_targets_selected_display"), ref.invariant("notch_display_is_owner_controlled")]
}

ael.Operation(ref.component("desktop"), "track_screen_lock") {
    title = "Track screen lock"
    statement = "Tracks the OS screen lock on desktop platforms and broadcasts changes to every renderer."
    description = "DesktopNotch seeds lock state from powerMonitor idle state at startup, treats any answer that is not a clear locked or unlocked result as unknown and locked, updates every window on lock-screen and unlock-screen events, hides or redacts the native notch panel while locked, and keeps privileged bridge calls restricted to the main window while the panel only observes pushed lock events (r4code#10/PR #45, r4code#81)."
    preserves = [ref.invariant("notch_hides_locked_decisions")]
}

ael.Operation(ref.component("desktop"), "notch_accessibility") {
    title = "Manage notch Accessibility permission"
    statement = "Reports the notch Accessibility permission state and requests it from the desktop UI, falling back to the conservative notch layout when trust is not granted."
    description = "DesktopNotch reads Electron's Accessibility trust on macOS and remembers whether a request was made to report granted, not-granted, not-requested, or unknown; requesting access is a human-only desktop action that prompts the system and opens the Accessibility pane with the existing Mac permission helper when still not granted, and no MCP tool triggers or writes it. The read-only state travels to the server in memory through the optional notchAccessibility field of server.reportClientActivity and is read by t3_notch_accessibility_read under the owner/member scope and informational limit of notch_accessibility_state_is_informational. The permission only gates reading menu bar item geometry for clearance; the native surface, answers, and lock hiding work without it (r4code#81)."
    preserves = [ref.invariant("notch_surface_clears_menu_bar")]
}

ael.Operation(ref.component("web"), "coordinate_notch_decisions") {
    title = "Coordinate notch decisions"
    statement = "Derives open decisions for the notch, answers after rechecking lock and permission, and reports panel height."
    description = "NotchDecisionCoordinator reads Q1 workflow questions and waiting thread rows across connected environments, filters by opt-in, expiry, and answered keys, owns the panel's view over the per-run channel, refuses answers while locked, closed, expired, unpermitted, or disabled, rechecks the host lock immediately before answering, sends askedAt, forwards the host notch layout, display preference, and Accessibility state to the panel, reports the notch decision settings and applied server revisions, subscribes to subscribeNotchDisplay and subscribeNotchSettings for this device and applies each new server revision to client settings, and announces decisions through the configured notification surface; NotchPanel only draws the notch-anchored surface and posts interactions (r4code#10/PR #45, r4code#81, v6, v7, r4code#117)."
    reads = [ref.component("web").state("notch_decisions")]
    writes = [ref.component("web").state("notch_decisions")]
    preserves = [ref.invariant("notch_hides_locked_decisions"), ref.invariant("notch_display_is_owner_controlled"), ref.invariant("notch_settings_is_owner_controlled")]
}

ael.Operation(ref.component("web"), "configure_notch_display") {
    title = "Configure and sync notch display"
    statement = "Lets the person choose main or automatic in Notch settings and applies a server-driven display change live to this device's client settings and desktop panel."
    description = "NotchDecisionSettings renders the Notch display row under Notch settings with the same main (Main display) and automatic (Automatic) values and labels used by the MCP contract; choosing a value persists it as the per-device ClientSettings notchDisplay patch. The desktop renderer reports the preference and its last applied server revision in the existing server.reportClientActivity activity report for this device's clientId. NotchDecisionCoordinator subscribes to subscribeNotchDisplay for this clientId over the t3 protocol, applies each new update revision to ClientSettings notchDisplay, acknowledges the revision in its next report so an older pending update cannot override a newer local choice, and forwards the preference in NotchPanelState so DesktopNotch updates the selected display and panel bounds live. Errors are ignored so display state never blocks the notch or decisions, and no server-persisted setting or lock gate is added (r4code#81 v7, v8)."
    preserves = [ref.invariant("notch_display_is_owner_controlled")]
}

ael.Operation(ref.component("web"), "configure_notch_settings") {
    title = "Configure and sync notch decision settings"
    statement = "Lets the person change enabled, surface, silent, and expiryMinutes in Notch settings and applies a server-driven settings change live to this device's client settings."
    description = "NotchDecisionSettings renders the existing Notch decisions switch, Where decisions appear select (notch, notifications, both), Keep decisions quiet switch, and Hide after select with the same values and labels used by the MCP contract; each choice persists as the per-device ClientSettings notchDecisionsEnabled, notchDecisionSurface, notchDecisionSilent, or notchDecisionExpiryMinutes patch. The desktop renderer reports the current enabled, surface, silent, and expiryMinutes values and its last applied server revision in the existing server.reportClientActivity activity report for this device's clientId and only to the primary environment. NotchDecisionCoordinator subscribes to subscribeNotchSettings for this clientId over the t3 protocol, applies each new update revision to ClientSettings, acknowledges the revision in its next report so an older pending update cannot override a newer local choice, and keeps the Settings rows live. Errors are ignored so settings state never blocks the notch or decisions, and no server-persisted setting or lock gate is added (r4code#117)."
    preserves = [ref.invariant("notch_settings_is_owner_controlled")]
}

ael.Operation(ref.component("web"), "manage_bots_in_sidebar") {
    title = "Manage bots in the sidebar"
    statement = "Lists each project's bots and, under each bot, its runs and threads in the sidebar, opens run threads like any other thread, and exposes management controls only with the bot management permission."
    description = "The sidebar loads bots only for expanded projects or projects with bots, using a bounded summary (bots and latest runs, no events) or the existing snapshot only where needed; it groups each bot with its recent runs and run threads under its project in both sidebar layouts, opens a run's thread through the ordinary thread route, and reuses the bot editor and status commands; create, edit, pause, resume, restore, and archive controls render only when the session may manage bots, while members read bots and runs without actions; the board section and mentions remain (r4code#83)."
    preserves = [ref.invariant("bot_management_requires_owner_attribution")]
}

ael.Operation(ref.component("web"), "manage_workflow_hooks") {
    title = "Manage workflow hooks"
    statement = "Lists registered workflow hook paths and rotates a hook token from the owner-only Workflows definitions view."
    description = "The owner-only hooks section of the Workflows Definitions view reads workflows.hooks and calls workflows.rotateHook, showing each registered hook's workflow, hook name, and current path with copy and rotate actions; rotation replaces the displayed path and tells the owner the old path stopped working. Controls render only for an owner session with the hook permission while the server refuses member and restricted sessions, hooks data is never fetched for non-owners, strings are translated in apps/web translations, and mobile workflow screens require no new hook management beyond additive protocol compatibility (r4code#73)."
    preserves = [ref.invariant("workflow_hook_tokens_rotate")]
}

impl.Bind(ref.component("server").operation("manage_project_bots")) {
    code = [
        impl.symbol("ProjectBots", file = "apps/server/src/bots/ProjectBots.ts", purpose = "Lists, creates, edits, and changes status of project bots under one lock.")
    ]
}

impl.Bind(ref.component("web").operation("manage_bots_in_sidebar")) {
    code = [
        impl.file("apps/web/src/components/Sidebar.tsx", purpose = "Lists each project's bots and their run threads in the sidebar and exposes management controls per permission.")
    ]
}

impl.Bind(ref.component("web").operation("manage_workflow_hooks")) {
    code = [
        impl.symbol("WorkflowHooksSection", file = "apps/web/src/components/workflows/WorkflowHooksSection.tsx", purpose = "Renders the owner-only hooks list with copy and rotate actions and loads hooks only for owners.")
        impl.file("apps/web/src/components/workflows/WorkflowDefinitionEditor.tsx", purpose = "Places the hooks section in the Workflows Definitions view.")
        impl.file("packages/client-runtime/src/state/server.ts", purpose = "Declares the guarded workflowHooks query and rotateWorkflowHook RPC command.")
    ]
}

impl.Bind(ref.invariant("workflow_hook_tokens_rotate")) {
    verified_by = [
        impl.file("apps/server/src/workflows/WorkflowHookRotation.test.ts", purpose = "Covers owner and revocation rotation, retired tokens failing closed before runs, idempotency and rate limits, restarts and concurrent engines, and valid owner-sealed runs.")
        impl.file("apps/server/src/workflows/WorkflowHookAccess.test.ts", purpose = "Covers the real t3_workflow MCP toolkit and WS RPC owner-only rule accepting the owner and refusing member, unattributable, absent, linked, peer-forwarded, read-only, and bot-run callers without exposing paths or rotating tokens.")
        impl.file("scripts/e2e/workflow-hooks.spec.ts", purpose = "Covers owner UI and MCP rotation, retired-path refusal, valid delivery, member-revocation rotation, and hidden controls for viewers in the real built app.")
    ]
}

impl.Bind(ref.invariant("bot_management_requires_owner_attribution")) {
    verified_by = [
        impl.file("apps/server/src/bots/BotManagementAccess.test.ts", purpose = "Covers the owner-only bot tools accepting owner attribution and refusing member, unattributable, absent, linked (including peer-forwarded), and bot-run callers, plus the member write RPC refusal.")
    ]
}

impl.Bind(ref.invariant("shared_project_agent_is_confined")) {
    verified_by = [
        impl.file("apps/server/src/mcp/sharedProjectConfinement.test.ts", purpose = "Covers shared-project refusal of another project, every project at any depth, another named project or thread, a thread with no project, a linked environment, and a missing or other-project scheduled task, fail-closed refusals when the thread service, project member grants, bot registry, or caller thread project cannot be read or resolved, the bot run's tool, thread, and project limits even in an unshared project and with no project, plus own-project calls and filtered project listing, and owner-project agents left unconfined.")
    ]
}

impl.Bind(ref.invariant("workflow_action_provenance_is_rechecked")) {
    verified_by = [
        impl.file("apps/server/src/orchestration-v2/DelegatedTaskQuestionReactor.provenance.test.ts", purpose = "Covers delegated-task question wake provenance copied from member and owner child runs and the unattributable marker when the child run, node, or projection cannot be resolved.")
        impl.file("apps/server/src/workflows/WorkflowActionProvenance.test.ts", purpose = "Covers member signal and resume provenance, destination-project checks for run and channel signals, single-project channel binding, refusal of unattributable, revoked, and unavailable grants, and revalidation of buffered signals on both delivery paths with discard and logged reason.")
        impl.file("apps/server/src/mcp/toolkits/workflow/provenance.test.ts", purpose = "Covers the real t3_workflow toolkit refusing linked callers before signalling or resuming, passing owner, member, and internal caller provenance, and returning channel project refusals as invalid_request.")
    ]
}

impl.Bind(ref.invariant("workflow_channel_belongs_to_one_project")) {
    verified_by = [
        impl.file("apps/server/src/persistence/Migrations/140_WorkflowChannelProjects.test.ts", purpose = "Covers migration backfill of single-project bindings and conflicts only from project waits, without binding member mail or deleting waits or mail.")
        impl.file("apps/server/src/workflows/WorkflowStore.test.ts", purpose = "Covers channel binding, claim, release of an empty conflict while waits or live mail block it, persistence across wait close, wait open and reopen refusals including a no-project reopen, and legacy conflict listing.")
        impl.file("apps/server/src/workflows/WorkflowActionProvenance.test.ts", purpose = "Covers wait refusal and paused detail, member channel signal ambiguity and non-binding delivery, step channelSender binding including cross-project step refusal, signalAll project and conflict checks, conflict release by wait and step claims, and legacy conflicted channel refusal while waits or live mail remain.")
        impl.file("apps/server/src/mcp/toolkits/workflow/provenance.test.ts", purpose = "Covers t3_workflow returning a channel project refusal as a clear invalid_request.")
        impl.file("scripts/e2e/workflow-channel.spec.ts", purpose = "Covers MCP start and read of a refused run, MCP channel signal delivery in the bound project, and the paused run reason in the Workflows UI.")
    ]
}

impl.Bind(ref.invariant("board_deliveries_converge_once")) {
    verified_by = [
        impl.file("apps/server/src/board/BoardDeliveryConvergence.test.ts", purpose = "Covers deduplicated resends and restarts, transient store retries, relaunch of pending deliveries after status or wake failures without a second wake or run, and one follow-up pass for an in-flight resend.")
    ]
}

impl.Bind(ref.invariant("bot_run_window_gates_turns")) {
    verified_by = [
        impl.file("apps/server/src/bots/BotRunWindow.test.ts", purpose = "Covers registry rebuilds from a still-running run and server-started turns, refusal of client and unadmitted turns, closed windows after settlement, and pause, archive, project, and removed-bot refusals.")
    ]
}

impl.Bind(ref.invariant("bot_answer_requires_human")) {
    verified_by = [
        impl.file("apps/server/src/mcp/toolkits/thread/BotAnswerRequiresHuman.test.ts", purpose = "Covers t3_pending_request refusing agent threads, absent clients, and linked or sender-thread clients on a bot run before dispatch, and accepting only a threadless client token as owner.")
        impl.file("apps/server/src/orchestration-v2/BotAnswerRequiresHuman.test.ts", purpose = "Covers the orchestrator accepting only the run's member or an out-of-band ownerAnswer grant and refusing absent, unattributable, mismatched, other-member, and ended-run answers without recording or dispatching them.")
        impl.file("apps/server/src/bots/BotAnswerRefusal.test.ts", purpose = "Covers ProjectBots.answerRefusal allowing only the owner or the run's mentioner while the run is running and refusing other members, the unattributable marker, owner-invoked runs, and ended runs.")
    ]
}

impl.Bind(ref.invariant("voice_quoted_result_blocks_tasks")) {
    verified_by = [
        impl.file("apps/server/src/threadCall/QuotedVoiceResultBlocksTasks.test.ts", purpose = "Covers contamination blocking until the person's audio commits and blocking again after the next quoted result, refusal of contaminated tasks and retries as not_sent, refusal of a task provoked by a server note on the real sideband, and queuing again once the provider reports the person spoke.")
    ]
}

impl.Bind(ref.invariant("thread_call_ends_once")) {
    verified_by = [
        impl.file("apps/server/src/threadCall/ThreadCallEndsOnce.test.ts", purpose = "Covers one call per thread, hangup ending once with one provider stop, a dying provider stop still ending the call and freeing the thread, service close stopping active and negotiating calls, provider closed/error mapping with one hangup only on error, access revocation hangup, real sideband close code mapping, and OpenAiRealtimeVoice hanging up once on an empty answer or interrupted read.")
    ]
}

impl.Bind(ref.invariant("runtime_answer_delivery_tracked")) {
    verified_by = [
        impl.file("apps/server/src/orchestration-v2/RuntimeAnswerDeliveryTracking.test.ts", purpose = "Covers one winner for concurrent answers, delivery pending/applied/not_applied transitions with late-confirm immunity, startup and shutdown recovery marking unconfirmed answers not_applied while keeping applied ones, and message-mode answers moving to next_turn.")
    ]
}

impl.Bind(ref.invariant("workflow_answer_has_single_winner")) {
    verified_by = [
        impl.file("apps/server/src/workflows/WorkflowAnswerSingleWinner.test.ts", purpose = "Covers idempotent wait reopen replay under the same token, stable again wake tokens across an engine replay, and closed-asking refusals for accepted, withdrawn, timed-out, and plain-signal answers.")
    ]
}

# ---------------------------------------------------------------------------
# Anchors and verifiers for the desktop bridge and notch surfaces.
# ---------------------------------------------------------------------------

impl.Bind(ref.interface("desktop_bridge_ipc")) {
    code = [
        impl.file("apps/desktop/src/ipc/DesktopIpc.ts", purpose = "Routes privileged IPC methods and rejects senders other than the main window.")
        impl.file("apps/desktop/src/preload.ts", purpose = "Exposes the typed desktop bridge to renderers.")
        impl.file("packages/contracts/src/ipc.ts", purpose = "Defines the desktop bridge and notch IPC contracts.")
    ]
}

impl.Bind(ref.interface("notch_view_channel")) {
    code = [
        impl.symbol("notchChannelName", file = "apps/web/src/components/notch/notchChannel.ts", purpose = "Derives the per-app-run channel name from the token.")
        impl.symbol("notchChannelToken", file = "apps/web/src/components/notch/notchChannel.ts", purpose = "Reads the channel token from the notch window hash.")
        impl.file("apps/web/src/components/notch/NotchPanel.tsx", purpose = "Draws the view received over the channel and posts interactions and height.")
    ]
}

impl.Bind(ref.component("web").state("notch_decisions")) {
    code = [
        impl.file("apps/web/src/components/notch/notchDecisions.logic.ts", purpose = "Keys, expires, orders, and blocks notch decisions.")
        impl.file("apps/web/src/components/notch/useNotchDecisions.ts", purpose = "Reads open workflow questions and waiting rows for the coordinator.")
    ]
}

impl.Bind(ref.component("desktop").state("notch_surface")) {
    code = [
        impl.symbol("DesktopNotch", file = "apps/desktop/src/notch/DesktopNotch.ts", purpose = "Holds display selection, simulated notch geometry, panel bounds, layout, and Accessibility state for the notch surface.")
        impl.file("apps/desktop/src/notch/DesktopNotch.ts", purpose = "Selects the main or hardware-notch display, simulates the notch on displays without a cutout, holds native panel geometry and Accessibility state, and keeps the hosted view untrusted.")
    ]
}

impl.Bind(ref.component("desktop").operation("notch_accessibility")) {
    code = [
        impl.symbol("DesktopNotch", file = "apps/desktop/src/notch/DesktopNotch.ts", purpose = "Exposes the current Accessibility state through the notch layout while its module helpers request and report it.")
        impl.file("apps/desktop/src/notch/DesktopNotch.ts", purpose = "Reports and requests the macOS Accessibility permission state for notch menu-bar clearance.")
        impl.file("apps/desktop/src/permissions/MacPermissions.ts", purpose = "Shows the existing macOS permission helper when Accessibility is still not granted.")
    ]
}

impl.Bind(ref.component("desktop").operation("show_notch_panel")) {
    code = [
        impl.symbol("DesktopNotch", file = "apps/desktop/src/notch/DesktopNotch.ts", purpose = "Creates, positions on the selected or simulated notch, shows, animates, hides, and redacts the native macOS notch panel and mints its channel token.")
    ]
}

impl.Bind(ref.component("desktop").operation("track_screen_lock")) {
    code = [
        impl.symbol("DesktopNotch", file = "apps/desktop/src/notch/DesktopNotch.ts", purpose = "Seeds and broadcasts screen-lock state to every renderer and hides or redacts the notch panel while locked.")
    ]
}

impl.Bind(ref.component("web").operation("coordinate_notch_decisions")) {
    code = [
        impl.symbol("NotchDecisionCoordinator", file = "apps/web/src/components/notch/NotchDecisionCoordinator.tsx", purpose = "Owns notch views, answer rechecks, thread opening, notifications, and live notch display synchronization in the main window.")
        impl.symbol("NotchPanel", file = "apps/web/src/components/notch/NotchPanel.tsx", purpose = "Draws the pushed view and posts interactions without privileged IPC.")
    ]
}

impl.Bind(ref.component("web").operation("configure_notch_display")) {
    code = [
        impl.file("apps/web/src/components/settings/NotchDecisionSettings.tsx", purpose = "Renders the Notch display setting with the same main and automatic values as MCP.")
        impl.file("apps/web/src/components/settings/settingsSearch.ts", purpose = "Makes the Notch display setting searchable.")
        impl.file("apps/web/src/components/notch/NotchDecisionCoordinator.tsx", purpose = "Subscribes to server notch display updates, applies and acknowledges each revision, and forwards the preference to the desktop panel.")
        impl.file("apps/web/src/lib/backgroundActivityReporter.ts", purpose = "Reports the notch display preference and applied revision with client activity.")
        impl.file("apps/web/src/state/notchDisplay.ts", purpose = "Declares the per-environment subscribeNotchDisplay subscription atom.")
        impl.file("packages/contracts/src/settings.ts", purpose = "Adds the per-device notchDisplay client setting and patch field.")
        impl.file("packages/contracts/src/ipc.ts", purpose = "Carries notchDisplay in the existing notch panel state.")
    ]
}

impl.Bind(ref.component("web").operation("configure_notch_settings")) {
    code = [
        impl.file("apps/web/src/components/settings/NotchDecisionSettings.tsx", purpose = "Renders the enabled, surface, silent, and expiry settings rows with the same values as MCP.")
        impl.file("apps/web/src/components/notch/NotchDecisionCoordinator.tsx", purpose = "Reports notch decision settings, subscribes to server notch settings updates, and applies and acknowledges each revision.")
        impl.file("apps/web/src/lib/backgroundActivityReporter.ts", purpose = "Reports the notch decision settings and applied revision with client activity to the primary environment.")
        impl.file("apps/web/src/state/notchSettings.ts", purpose = "Declares the per-environment subscribeNotchSettings subscription atom.")
        impl.file("packages/contracts/src/notchSettings.ts", purpose = "Defines the notch decision settings contracts, devices, and revisioned update payloads.")
        impl.file("packages/contracts/src/settings.ts", purpose = "Keeps the per-device notch decision client settings and patch fields on ClientSettings.")
    ]
}

impl.Bind(ref.invariant("notch_hides_locked_decisions")) {
    verified_by = [
        impl.file("apps/desktop/src/notch/DesktopNotchLock.test.ts", purpose = "Covers lock broadcast to every window, startup locked state, unknown treated as locked, and lock tracking on platforms without a notch.")
        impl.file("apps/web/src/components/notch/notchLock.logic.test.ts", purpose = "Covers locked views hiding title, choices, thread link, and next action, redaction, lock precedence in answer blocking, hidden titles, and neutral notifications.")
        impl.file("apps/web/src/components/notch/NotchPanelLock.browser.test.tsx", purpose = "Covers the panel hiding actions while locked and following pushed lock changes without host IPC.")
        impl.file("apps/web/src/components/notch/NotchDecisionCoordinatorLock.browser.test.tsx", purpose = "Covers the coordinator drawing a locked view with no decision text or actions until the lock is confirmed off and refusing answers when the lock recheck is locked, unknown, or unreadable.")
    ]
}

impl.Bind(ref.invariant("notch_surface_clears_menu_bar")) {
    verified_by = [
        impl.file("apps/desktop/src/notch/notchSurfaceClearance.test.ts", purpose = "Covers cutout-confined and simulated-notch top bands without Accessibility, click-through outside the drawn surface, free-space expansion only when granted, and helper fallback states.")
    ]
}

impl.Bind(ref.invariant("notch_surface_targets_selected_display")) {
    verified_by = [
        impl.file("apps/desktop/src/notch/notchDisplaySelection.test.ts", purpose = "Covers main display selection with a simulated notch on external monitors, automatic hardware-notch priority, lid-closed fallback, missing-helper fallback, and simulated notch geometry on displays away from the primary origin.")
    ]
}

impl.Bind(ref.invariant("notch_accessibility_state_is_owner_or_member_readable")) {
    verified_by = [
        impl.file("apps/server/src/notch/NotchAccessibilityRegistry.test.ts", purpose = "Covers t3_notch_accessibility_read through the MCP server for owner, approved owner client, member-own, unattributable, unreadable provenance, removed member, linked, and peer-forwarded callers, plus in-memory reporting, disconnect cleanup, explicit provenance, and rejection of the denied state name.")
    ]
}

impl.Bind(ref.invariant("notch_display_is_owner_controlled")) {
    verified_by = [
        impl.file("apps/server/src/notch/NotchDisplayRegistry.test.ts", purpose = "Covers in-memory display reporting and scoping, identity-scoped owner/member self-device writes with cross-user/ambiguous/unknown refusals, stale and older revision acknowledgment, the exact restart repro where a previous boot's token cannot clear a pending update, live updates, ambiguous own devices, invalid values, and owner/member/unattributable/linked/read-only refusals through the real MCP toolkit.")
        impl.file("apps/server/src/ws.test.ts", purpose = "Covers subscribeNotchDisplay delivering each owner and member session only updates attributed to its own identity so removing the stream filter fails the test.")
        impl.file("scripts/e2e/notch-mcp.spec.ts", purpose = "Covers a real MCP display change reaching the built app and desktop bridge, the Settings select change reflected back through t3_notch_display_read, a read-only MCP client being refused a display write, and the owner being refused a member's device.")
    ]
}

impl.Bind(ref.invariant("notch_settings_is_owner_controlled")) {
    verified_by = [
        impl.file("apps/server/src/notch/NotchSettingsRegistry.test.ts", purpose = "Covers in-memory settings reporting and scoping, identity-scoped owner/member self-device partial-patch writes with cross-user/ambiguous/unknown/missing-own-device/empty-patch refusals, invalid values, stale and older revision acknowledgment, the restart repro where a previous boot's token cannot clear a pending update, live updates, concurrent monotonic revisions, and owner/member/unattributable/linked/peer-forwarded/read-only/removed-member refusals through the real MCP toolkit.")
        impl.file("apps/server/src/ws.test.ts", purpose = "Covers subscribeNotchSettings delivering each owner and member session only updates attributed to its own identity so removing the stream filter fails the test.")
        impl.file("apps/server/src/mcp/sharedProjectConfinement.test.ts", purpose = "Covers t3_notch_settings_set refusal to bot runs in the bot-refused tools matrix.")
        impl.file("apps/web/src/lib/backgroundActivityReporter.test.ts", purpose = "Covers notch decision settings being reported only to the primary environment and not to remote environments.")
        impl.file("scripts/e2e/notch-mcp.spec.ts", purpose = "Covers a real MCP settings change reaching the Settings rows, Settings changes returning through t3_notch_settings_read, a read-only MCP client being refused a settings write, and the owner being refused a member's device.")
    ]
}
