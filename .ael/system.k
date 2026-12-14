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
    description = "Payload schemas live in packages/contracts and both sides import them. Every RPC declares its required scope in clientRpcPermissions and then passes project-member rules on member sessions; subscriptions deliver only the state a client needs (r4code#24, #33, #34, #35, #40, #41, #45)."
}

ael.Interface("mcp_tool_surface") {
    title = "MCP tool surface"
    statement = "Exposes thread, board, project, and workflow tools to agent sessions and outside MCP clients under per-tool access declarations."
    mechanism = "api"
    compatibility = "Every tool declares its access level statically; tools added without a declaration are refused, and outside clients reach only the runtime-mode ceiling their approval allows."
    delivery = "MCP over HTTP at /mcp for OAuth clients and in-process session credentials for agent threads; arguments and results are schema-checked before dispatch."
    description = "McpToolAccess checks each declaration and thread scope, outside clients get only the runtime-mode tools their approval allows, and shared projects and bot runs confine calls to their project and credentials (r4code#13, #24, #34, #40)."
}

ael.Interface("sqlite_persisted_schema") {
    title = "Persisted SQLite schema"
    statement = "Stores server events, projections, receipts, boards, bots, and workflow waits in one SQLite database migrated forward by number."
    mechanism = "format"
    compatibility = "Forward-only numbered migrations; an upgrade preserves projections, retained events stay decodable, and a previous database is verified on an isolated copy before release."
    description = "Migration 133 adds project_board_posts and project_board_deliveries, 135 adds workflow_answer_receipts, and 136 adds project_bots, project_bot_runs, and project_bot_events (r4code#34, #35, #40). The bounded event log is not replayed to rebuild every projection, so stored rows and retained events must remain decodable."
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
    description = "Introduced by r4code#13 and implemented in PR #40 with migration 136. Bots are native R4Code principals, not a proxy to an external provider. A mention queues a run only while the mentioner can still run the project; each run owns a thread confined to the project even when the project is unshared, loads only the MCP servers its own tool switches turn on (541b8e559c in PR #40), and resolves only the host credential names its bot declares. Its MCP tools cannot start or message other threads, tasks, workflows, or pull-request watches, and a bot's board post wakes other bots but never an agent thread."
    rationale = "A mention must never raise the mentioner's access or let a bot's tool call escape its project; default-denying MCP servers and host credentials keeps stored secrets and OAuth grants the editor did not tick out of its session, and tool confinement keeps runs inside the archive and project limits the bot exposes."
    rejected_alternatives = {
        external_bot_proxy = "Importing a hosted bot provider keeps identity and history outside R4Code and bypasses project roles, mention provenance, and archive limits; G1/D1 found no viable proxy and bots stay native (docs/r4code/proxy-grok-bot.md, docs/r4code/proxy-dots.md)."
        inherit_project_mcp_servers = "A bot inheriting every project MCP server reached stored secrets or OAuth grants its editor never ticked; PR #40 switched to default-deny with explicit bot overrides."
        mention_raises_access = "Taking permissions from the bot instead of the mentioner would let a member wake work beyond their own role."
    }
    governs = [ref.component("server"), ref.component("contracts"), ref.component("web"), ref.component("desktop")]
}

ael.Decision("bot_runs_admit_turns_by_run_window") {
    title = "Bot run windows admit turns"
    statement = "A bot thread starts only server-marked turns while its run's admission window is open."
    description = "Introduced by r4code#13 and implemented in PR #40. The run opens a window for its thread before launch and closes it when the run settles, rebuilding windows from runs still running after a restart. Client turns in a bot thread are refused before enqueue; only a turn marked serverStarted starts, and only while the window is open. Pause lets the started run finish but refuses later turns; archive interrupts running runs and cancels the queue."
    rationale = "Every bot execution must belong to one counted run so concurrency limits, member access, archive, and tools that act for a run cannot be bypassed by writing into its thread; rebuilding open windows from running rows lets a restart resume only the work the bot actually owed."
    rejected_alternatives = {
        client_turns_in_bot_threads = "Accepting ordinary messages in a bot thread starts untracked turns outside the concurrency limit and after the run or archive ended."
        trust_message_id_only = "Deriving membership from the message id would let a client pick a board-shaped id or continue a finished run; the server-stamped window and serverStarted flag must both hold."
        in_memory_only_window = "A window that exists only in memory could not recover after a restart; the registry rebuilds it from the run rows the database still has running."
    }
    governs = [ref.component("server")]
}

ael.Decision("bot_answers_are_human_acts") {
    title = "Bot answers are human acts"
    statement = "Only a live run's mentioner, the owner's session, or an owner-approved threadless MCP client answers a bot run."
    description = "Introduced by r4code#13 and implemented in PR #40; the owner-answer path follows the member answer rules from r4code#24 and #34. Answering a bot run's runtime request is refused unless the run is open and the actor is the member the run acts for or a verified owner session; an outside MCP client with no thread of its own answers as the owner. No agent thread answers a run, and a linked environment's agent call is not a human owner answer; that divergence is tracked in r4code#55 and is not legitimized here."
    rationale = "A bot runs in a thread the owner cannot type into, so its questions and approvals still need a person; letting an agent answer its own run would turn an approval or question into self-authorization and let a mention escape the person who started it."
    rejected_alternatives = {
        any_editor_answers = "Letting any project editor answer a run would let a different member speak for the mentioner and change work started on another person's behalf."
        agent_threads_answer = "A thread or agent turn answering a run would let the agent approve or answer its own question without a human, so every agent-thread answer is refused."
        any_mcp_client_answers = "Treating every MCP client as the owner would let a peer-linked environment's agent answer a run; only a threadless owner-approved client qualifies (r4code#55)."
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

ael.Decision("workflow_answers_name_their_asking") {
    title = "Workflow answers name their asking"
    statement = "A workflow answer names the asking it answers, so one valid answer wins and a same-session retry succeeds."
    description = "Introduced by r4code#8 and implemented in PR #35 with migration 135. The workflows.answer call accepts the question's askedAt from web and notch; a stale asking, late answer, or losing answer fails with WorkflowInputError, while a session retrying its own winning answer with the same content succeeds from a receipt keyed by (run, name, askedAt) that stores the session and a SHA-256 digest of the canonical fields. A caller omitting askedAt keeps the legacy signal path for older clients, and workflows remain owner-only."
    rationale = "Two clients or a reconnect can answer one question at once; without the asking version a pending answer could wake whatever question reuses the name next, and without a content receipt a retry after a lost reply looks like a rival answer."
    rejected_alternatives = {
        accept_latest_answer = "Last-writer-wins lets a late answer to an already answered or re-asked question change the outcome or answer a future wait."
        drop_duplicate_silently = "Returning success for a losing answer or dropping a stale one hides that the person's answer did not apply, so refused answers raise a clear error."
        store_answer_text_as_receipt = "Keeping the full answer would retain user content; the receipt stores only the session and a SHA-256 digest of the canonical given fields."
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
    description = "Introduced by r4code#12 and implemented in PR #41. The server owns the OpenAI Realtime sideband and exposes one send_to_agent tool; each tool call becomes one queued message from the caller with command and message ids derived from the call and tool call ids, bounded to 8000 characters. The agent's final reply reaches the voice as one fixed framing line plus the text as a JSON string in a user message, never a system message; once quoted output enters, every send_to_agent is refused with not_sent until input_audio_buffer.committed arrives, and only a task's confirmed result is spoken. Hanging up stops following tasks but never the tasks themselves."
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
    description = "Introduced by r4code#12 after r4code#11 and implemented in PR #41. A call is keyed by thread and holds a reconnect grace of 20 seconds while no client follows it; it ends on hangup, provider close or error, thread deletion reported as provider-closed so older clients decode it, loss of the member's access to the thread, or the grace expiring. The server orders voice tool calls through one consumer, follows each task independently, and hangs up a provider call exactly once even when negotiation fails, the service closes, or the call arrives after closing. Audio and transcripts are never persisted."
    rationale = "The provider key and sideband stay on the server so a reconnecting client keeps its task, and an event stream failure must not be mistaken for a deletion or leave a remote call running without an owner."
    rejected_alternatives = {
        client_owns_sideband = "Putting the provider control channel or key in the browser leaks the key and loses task state when a client disconnects."
        new_end_reason_for_deletion = "Adding a new end reason breaks strict decoders in older clients; deletion reuses provider-closed which every client already decodes."
        close_without_hangup = "Ending only the local map leaves the provider call running and billed with nobody responsible, so negotiation failure and service shutdown hang it up once."
    }
    governs = [ref.component("server"), ref.component("contracts"), ref.component("client_runtime"), ref.component("web"), ref.component("desktop")]
}

ael.Decision("member_provenance_is_rechecked") {
    title = "Member-stamped work is rechecked"
    statement = "A member's action carries server-stamped provenance that every queued send, wake, run start, and call rechecks."
    description = "Introduced by r4code#24 and extended through r4code#34, #35, #40, and #41. The session decides a board author, voice caller, or member id, never the payload; messages, queued runs, board posts, bot runs, and calls carry the server-stamped requestedByMemberId. A member RPC names its project or thread and passes the ProjectMemberRpc editor or viewer rule, and queued work is checked again when it starts: a bot run whose mentioner lost editor access is cancelled, wakes are refused, voice sends are refused and active calls end with access-revoked, and the provider start gate checks both the person who asked and the person whose words are sent. Changes to grants end member sockets so subscriptions restart."
    rationale = "A member can lose access or be removed while work waits in a queue; trusting a client-stamped identity or only checking at enqueue would let a delayed message, wake, or bot run act on a project the person can no longer reach."
    rejected_alternatives = {
        trust_payload_author = "Letting a request name its member lets a member impersonate another or the owner; the transport derives identity from the authenticated session."
        check_only_at_enqueue = "Queued messages, wakes, and runs outlive the role that created them; rechecking at start and on grant change makes revocation effective."
        filter_by_scopes = "Scopes cannot name a project, so project roles need per-RPC project and thread rules rather than broader token scopes."
    }
    governs = [ref.component("server"), ref.component("contracts"), ref.component("client_runtime")]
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

ael.Invariant("bot_answer_requires_human") {
    title = "Bot answers require a human"
    statement = "A bot run's runtime request is answered only by its mentioner's session, the owner's session, or a threadless owner-approved MCP client."
    category = "security"
    scope = [ref.component("server")]
    description = "The answer path requires an open run and a verified member or owner session; agent threads are refused. A peer-linked environment's agent call qualifying as an owner answer is a known divergence tracked in r4code#55 and is not part of this guarantee."
}

ael.Invariant("workflow_answer_has_single_winner") {
    title = "Workflow answer has single winner"
    statement = "At most one answer wins a workflow asking, and a retry of that same session's answer succeeds without answering again."
    category = "consistency"
    scope = [ref.component("server")]
    description = "The claim compares the asking's opened_at and writes one receipt keyed by run, name, and askedAt with the session and content digest; stale, late, and losing answers fail with WorkflowInputError (r4code#8/PR #35)."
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
    description = "The call slot resists concurrent starts, closing marks a call before settlement, hangup is registered once per provider call, and service close stops calls still negotiating (r4code#12/PR #41)."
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
}

ael.State(ref.component("server"), "bot_run_window") {
    title = "Bot run admission window"
    statement = "Tracks each bot thread's open run, its admitted message ids, and the member it acts for until the run settles."
    form = "model"
    persistence = "memory"
    access = "owner_only"
    concurrency = "single_owner"
    description = "ProjectBotRegistry holds openRuns in memory, opens a window before launch, closes it before a settled run leaves running, admits server continuations, and rebuilds windows from runs the database still has running after a restart (r4code#40)."
}

ael.State(ref.component("server"), "workflow_answer_receipts") {
    title = "Workflow answer receipts"
    statement = "Records one content digest and session for each winning workflow answer, keyed by run, wait name, and asking time."
    form = "store"
    persistence = "disk"
    access = "owner_only"
    concurrency = "single_owner"
    description = "Table workflow_answer_receipts from migration 135 (r4code#35); a same-session retry with the same canonical content matches the receipt, while stale, late, or losing answers never write one."
    preserves = [ref.invariant("workflow_answer_has_single_winner")]
}

ael.State(ref.component("server"), "thread_calls") {
    title = "Active thread calls"
    statement = "Holds at most one active voice call per thread with its reconnect grace, tasks, and end reason."
    form = "model"
    persistence = "memory"
    access = "owner_only"
    concurrency = "single_owner"
    description = "The server keeps each call's provider session, sideband key, tasks, and grace timer; it closes every remaining call on service close and never stores audio or transcripts (r4code#12/PR #41)."
    preserves = [ref.invariant("thread_call_ends_once"), ref.invariant("voice_quoted_result_blocks_tasks")]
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

ael.Operation(ref.component("server"), "respond_runtime_request") {
    title = "Respond to a runtime request"
    statement = "Records one answer to a pending thread request, enforces bot-run human answerers, and tracks delivery to the harness."
    description = "The orchestrator requires a pending, resumable request and one winning answer; on a bot run it also requires the open run window and either the run's member or a verified owner answer, and it stamps requestedByMemberId from the transport. The worker confirms delivery or startup recovery marks it not_applied (r4code#8/PR #35, r4code#13/PR #40; divergence r4code#55)."
    reads = [ref.component("server").state("bot_run_window"), ref.component("server").state("bot_store")]
    preserves = [ref.invariant("bot_answer_requires_human"), ref.invariant("runtime_answer_delivery_tracked")]
}

ael.Operation(ref.component("server"), "answer_workflow_question") {
    title = "Answer a workflow question"
    statement = "Answers the current workflow question once per asking and records a content receipt for idempotent retries."
    description = "A provided askedAt must match the open wait's opened_at, the answer is claimed in one update, and a receipt keyed by (run, name, askedAt) stores the session and content SHA-256 so the winning session's retry succeeds while stale, late, or losing answers fail with WorkflowInputError; a missing askedAt keeps the legacy signal path (r4code#8/PR #35)."
    writes = [ref.component("server").state("workflow_answer_receipts")]
    preserves = [ref.invariant("workflow_answer_has_single_winner")]
}

ael.Operation(ref.component("server"), "start_thread_call") {
    title = "Start a thread call"
    statement = "Starts at most one voice call for a thread and returns the negotiated transport after selecting its voice."
    description = "It resolves nativeVoice or provisions OpenAI Realtime with the server-held OpenAI key, holds the call slot while negotiating, registers exactly one hangup after the provider identifies the call, watches the thread for deletion and member access loss, and starts the 20-second reconnect grace (r4code#12/PR #41)."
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
    description = "It refuses a contaminated session or empty or oversized instruction, rechecks member access, derives command and message ids from the call and tool call ids for deduplication, sends as the caller, replies sent, orders tool calls from one consumer, and tells the voice only when the run completes, waits, fails, or stops (r4code#12/PR #41)."
    reads = [ref.component("server").state("thread_calls")]
    writes = [ref.component("server").state("thread_calls")]
    preserves = [ref.invariant("voice_quoted_result_blocks_tasks")]
}

# ---------------------------------------------------------------------------
# Anchors and verifiers for the server, persistence, and MCP contracts.
# ---------------------------------------------------------------------------

impl.Bind(ref.interface("t3_wire_protocol")) {
    code = [
        impl.symbol("WS_METHODS", file = "packages/contracts/src/rpc.ts", purpose = "Declares every t3 WebSocket method that carries client RPCs.")
        impl.symbol("CLIENT_GUARDED_RPC_SCOPES", file = "packages/contracts/src/clientRpcPermissions.ts", purpose = "Declares the required scope checked before project-member rules.")
        impl.file("packages/contracts/src/projectBoard.ts", purpose = "Defines board participant, post, delivery, and subscription payloads.")
        impl.file("packages/contracts/src/projectBots.ts", purpose = "Defines bot, run, notes, and tool-override payloads.")
        impl.file("packages/contracts/src/workflow.ts", purpose = "Defines workflow questions and answers with askedAt.")
        impl.file("packages/contracts/src/threadCall.ts", purpose = "Defines thread call start, hangup, and event payloads.")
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
        impl.symbol("make", file = "apps/server/src/board/ProjectBoard.ts", purpose = "Runs per-recipient delivery retries and per-post serialization.")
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

# ---------------------------------------------------------------------------
# Interfaces: desktop bridge and the main-window to notch-panel channel.
# ---------------------------------------------------------------------------

ael.Interface("desktop_bridge_ipc") {
    title = "Desktop bridge IPC"
    statement = "Exposes privileged desktop operations to the main renderer and pushes screen-lock changes to every renderer."
    mechanism = "api"
    compatibility = "Preload bridge methods typed in packages/contracts/src/ipc.ts; privileged invocations accept only the main window's webContents, while lock broadcasts reach every renderer."
    description = "DesktopIpc rejects invocations from any sender other than the main window; the notch panel is not a trusted sender and only observes the pushed lock event (r4code#10, #45)."
}

ael.Interface("notch_view_channel") {
    title = "Notch view channel"
    statement = "Shares a per-app-run token channel where the main window publishes notch views and the panel posts interactions."
    mechanism = "wire"
    compatibility = "The host passes a random per-app-run token in the notch window's #/notch?channel= query; a renderer without the token cannot join the channel."
    delivery = "The main window posts the latest view and panel height updates; the panel posts interactions and a ready message, and listens for pushed lock changes without calling privileged IPC."
    description = "The main window's NotchDecisionCoordinator decides views, answers, thread opening, and notifications while the panel only draws and reports back (r4code#10/PR #45)."
}

# ---------------------------------------------------------------------------
# Client decisions and notch guarantees.
# ---------------------------------------------------------------------------

ael.Decision("notch_panel_is_untrusted_view") {
    title = "Notch panel is an untrusted view"
    statement = "The notch panel draws views over a per-run token channel and follows pushed lock changes without privileged IPC."
    description = "Introduced by r4code#10 and implemented in PR #45 on top of r4code#8. The desktop host loads the web app's #/notch route in a transparent auxiliary window with a per-app-run channel token; the main window's NotchDecisionCoordinator owns decisions, answers, thread opening, and notifications. The panel never calls privileged desktop IPC because the bridge rejects any sender but the main window; it posts interactions and its measured height over the BroadcastChannel and only listens to pushed lock changes. Notch settings are per-device, opt-in, and cover notch, notifications, or both with silence and expiry; notifications announce and open a thread but never answer because free text cannot pick an option."
    rationale = "The panel loads the web app but is not the trusted main renderer; keeping state, permission checks, and answering in the main window while a per-run token gates the view channel prevents another renderer of the same origin from posting answers or reading decision text through the panel."
    rejected_alternatives = {
        notification_reply = "Electron notification reply is free text and cannot select one of a question's options, so notifications only announce and open the thread."
        panel_calls_ipc = "Making the panel a trusted IPC caller would let any renderer of the app origin join or drive decisions; only the main window holds the channel token and calls the host."
        global_channel_name = "A fixed BroadcastChannel name lets another app-origin renderer subscribe to views or post interactions; the host mints a random token per app run."
    }
    governs = [ref.component("desktop"), ref.component("web"), ref.component("contracts")]
}

ael.Invariant("notch_hides_locked_decisions") {
    title = "Notch hides locked decisions"
    statement = "While the screen is locked or its lock state is unknown, the notch and its notifications hide decision text and refuse answers."
    category = "security"
    scope = [ref.component("desktop"), ref.component("web")]
    description = "The coordinator rechecks the host lock immediately before sending an answer or opening a thread, treats an unknown lock as locked, and derives a view with null title and no available actions; the desktop host broadcasts lock changes to every renderer and reports unknown as locked (r4code#10/PR #45)."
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

ael.Operation(ref.component("desktop"), "show_notch_panel") {
    title = "Show notch panel"
    statement = "Shows or hides the transparent notch window and returns the per-app-run channel token to the main window."
    description = "DesktopNotch creates a frameless, always-on-top auxiliary window over the primary display's menu bar area, loads the web app at #/notch?channel=<random token>, sizes it from the renderer's measured height, shows it without taking focus, hides the reused panel when the main window closes, and reports layout and lock state; off macOS the panel and layout calls are no-ops (r4code#10/PR #45)."
    preserves = [ref.invariant("notch_hides_locked_decisions")]
}

ael.Operation(ref.component("desktop"), "track_screen_lock") {
    title = "Track screen lock"
    statement = "Tracks the OS screen lock on desktop platforms and broadcasts changes to every renderer."
    description = "DesktopNotch seeds lock state from powerMonitor idle state at startup, treats any answer that is not a clear locked or unlocked result as unknown and locked, updates every window on lock-screen and unlock-screen events, and keeps privileged bridge calls restricted to the main window while the panel only observes pushed lock events (r4code#10/PR #45)."
    preserves = [ref.invariant("notch_hides_locked_decisions")]
}

ael.Operation(ref.component("web"), "coordinate_notch_decisions") {
    title = "Coordinate notch decisions"
    statement = "Derives open decisions for the notch, answers after rechecking lock and permission, and reports panel height."
    description = "NotchDecisionCoordinator reads Q1 workflow questions and waiting thread rows across connected environments, filters by opt-in, expiry, and answered keys, owns the panel's view over the per-run channel, refuses answers while locked, closed, expired, unpermitted, or disabled, rechecks the host lock immediately before answering, sends askedAt, and announces decisions through the configured notification surface; NotchPanel only draws views and posts interactions (r4code#10/PR #45)."
    reads = [ref.component("web").state("notch_decisions")]
    writes = [ref.component("web").state("notch_decisions")]
    preserves = [ref.invariant("notch_hides_locked_decisions")]
}

# ---------------------------------------------------------------------------
# Anchors and verifiers for the server, persistence, and MCP contracts.
# ---------------------------------------------------------------------------

impl.Bind(ref.interface("t3_wire_protocol")) {
    code = [
        impl.symbol("WS_METHODS", file = "packages/contracts/src/rpc.ts", purpose = "Declares every t3 WebSocket method that carries client RPCs.")
        impl.symbol("CLIENT_GUARDED_RPC_SCOPES", file = "packages/contracts/src/clientRpcPermissions.ts", purpose = "Declares the required scope checked before project-member rules.")
        impl.file("packages/contracts/src/projectBoard.ts", purpose = "Defines board participant, post, delivery, and subscription payloads.")
        impl.file("packages/contracts/src/projectBots.ts", purpose = "Defines bot, run, notes, and tool-override payloads.")
        impl.file("packages/contracts/src/workflow.ts", purpose = "Defines workflow questions and answers with askedAt.")
        impl.file("packages/contracts/src/threadCall.ts", purpose = "Defines thread call start, hangup, and event payloads.")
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
        impl.symbol("make", file = "apps/server/src/board/ProjectBoard.ts", purpose = "Runs per-recipient delivery retries and per-post serialization.")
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

impl.Bind(ref.invariant("bot_answer_requires_human")) {
    verified_by = [
        impl.file("apps/server/src/mcp/toolkits/thread/handlers.test.ts", purpose = "Covers t3_pending_request refusing agent threads and accepting only a threadless client token as owner.")
    ]
}

impl.Bind(ref.invariant("voice_quoted_result_blocks_tasks")) {
    verified_by = [
        impl.file("apps/server/src/threadCall/OpenAiRealtimeVoice.test.ts", purpose = "Covers quoted result blocking until the person speaks and blocking again after the next quoted result.")
    ]
}

impl.Bind(ref.invariant("thread_call_ends_once")) {
    verified_by = [
        impl.file("apps/server/src/threadCall/OpenAiRealtimeVoice.test.ts", purpose = "Covers hanging the provider call up once when the answer is empty or its read is interrupted; full call-slot and lifecycle coverage is tracked in r4code#58.")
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

impl.Bind(ref.component("desktop").operation("show_notch_panel")) {
    code = [
        impl.symbol("DesktopNotch", file = "apps/desktop/src/notch/DesktopNotch.ts", purpose = "Creates, shows, and hides the notch auxiliary window and mints its channel token.")
    ]
}

impl.Bind(ref.component("desktop").operation("track_screen_lock")) {
    code = [
        impl.symbol("DesktopNotch", file = "apps/desktop/src/notch/DesktopNotch.ts", purpose = "Seeds and broadcasts screen-lock state to every renderer.")
    ]
}

impl.Bind(ref.component("web").operation("coordinate_notch_decisions")) {
    code = [
        impl.symbol("NotchDecisionCoordinator", file = "apps/web/src/components/notch/NotchDecisionCoordinator.tsx", purpose = "Owns notch views, answer rechecks, thread opening, and notifications in the main window.")
        impl.symbol("NotchPanel", file = "apps/web/src/components/notch/NotchPanel.tsx", purpose = "Draws the pushed view and posts interactions without privileged IPC.")
    ]
}

impl.Bind(ref.invariant("notch_hides_locked_decisions")) {
    verified_by = [
        impl.file("apps/desktop/src/notch/DesktopNotch.test.ts", purpose = "Covers lock broadcast to every window, startup locked state, and unknown treated as locked.")
        impl.file("apps/web/src/components/notch/notchDecisions.logic.test.ts", purpose = "Covers lock hiding titles and options and lock precedence over permission, closure, and expiry.")
        impl.file("apps/web/src/components/notch/NotchPanel.browser.test.tsx", purpose = "Covers the panel hiding actions while locked and following pushed lock changes without host IPC.")
    ]
}
