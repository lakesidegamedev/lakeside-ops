"use strict";

const fs = require("node:fs");
const path = require("node:path");

const identifier = /^[a-z\d][a-z\d_.-]*\/[a-z\d_.-]+$/i;

function repositoryNames(manifest, organization) {
  if (!manifest || !fs.existsSync(manifest)) return [];
  const entries = Object.values(
    JSON.parse(fs.readFileSync(manifest, "utf8")).entries || {},
  );
  return entries.flatMap((entry) => {
    const slug = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
      entry.remote || "",
    )?.[1];
    return slug?.split("/")[0].toLowerCase() === organization.toLowerCase()
      ? [slug]
      : [];
  });
}

// A registered upstream is eligible only when GitHub also confirms the studio fork.
function registeredUpstreams(manifest, organization) {
  if (!manifest || !fs.existsSync(manifest)) return {};
  const upstreams = {};
  for (const [name, entry] of Object.entries(JSON.parse(fs.readFileSync(manifest, "utf8")).entries || {})) {
    const remote = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(entry.remote || "")?.[1];
    if (entry.category === "projects" && remote && remote.split("/")[0].toLowerCase() !== organization.toLowerCase() &&
        remote.split("/")[1].toLowerCase() === name.toLowerCase()) {
      upstreams[remote.toLowerCase()] = organization + "/" + name;
    }
  }
  return upstreams;
}

function repositoryTarget(content, quote, cfg) {
  const fallback = cfg.gameRepoSlug || "lakesidegamedev/AHDGame";
  const org = fallback.split("/")[0];
  const known = cfg.projectRepositories || [];
  function find(text) {
    const words = String(text || "");
    const explicit = [
      ...words.matchAll(
        /\brepo(?:sitory)?\s+([\w.-]+\/[\w.-]+)|\b([\w.-]+\/[\w.-]+)(?=\s+(?:PR|pull request)\b|#\d)|https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/gi,
      ),
    ].map((m) => m[1] || m[2] || m[3]);
    const links = [
      ...words.matchAll(/https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)/gi),
    ].map((m) => m[1]);
    for (const token of words.match(/[\w.-]+\/[\w.-]+/g) || []) {
      if (token.split("/")[0].toLowerCase() === org.toLowerCase())
        explicit.push(token);
    }
    const prose = words.replace(/https?:\/\/\S+/gi, "");
    const names = new Set(
      (prose.toLowerCase().match(/[\w.-]+/g) || []).map((s) =>
        s.replace(/\.$/, ""),
      ),
    );
    if (!explicit.length) {
      for (const slug of known) {
        const name = slug.split("/")[1].toLowerCase();
        if (!names.has(name)) continue;
        // Common words such as “ask” name a repository only in repository context.
        if (
          /^[a-z]{1,4}$/.test(name) &&
          !new RegExp(
            "\\b(?:repo(?:sitory)?|in|for)\\s+" +
              name +
              "\\b|\\b" +
              name +
              "\\s+(?:repo(?:sitory)?|PR)\\b",
            "i",
          ).test(prose)
        )
          continue;
        explicit.push(slug);
      }
    }
    if (!explicit.length) explicit.push(...links);
    return [
      ...new Set(
        explicit.map((s) =>
          s
            .replace(/\.git$/i, "")
            .replace(/\.$/, "")
            .toLowerCase(),
        ),
      ),
    ];
  }
  const direct = find(content);
  const candidates = direct.length ? direct : find(quote);
  if (candidates.length > 1)
    return {
      error:
        "Which repository should I work on first? " + candidates.join(", "),
    };
  const slug = candidates[0] || fallback;
  if (
    !identifier.test(slug) ||
    slug.split("/")[0].toLowerCase() !== org.toLowerCase()
  )
    return {
      error:
        "My repository access covers " +
        org +
        ". The referenced repository is " +
        slug +
        ".",
    };
  return {
    explicit: !!candidates.length,
    slug: slug.toLowerCase() === fallback.toLowerCase() ? fallback : slug,
  };
}

// Keep short names current as repositories are created or renamed. A qualified
// target still resolves when GitHub is unavailable.
function repositoryResolver(cfg, list, log) {
  let known = cfg.projectRepositories || [];
  let refreshAt = 0;
  let refreshing;
  return async (text, quote) => {
    if (Date.now() >= refreshAt) {
      refreshing ||= Promise.resolve()
        .then(list)
        .then(
          (names) => {
            known = [
              ...new Set([...(cfg.projectRepositories || []), ...names]),
            ];
            refreshAt = Date.now() + 300000;
          },
          (error) => {
            refreshAt = Date.now() + 30000;
            log?.("Repository catalog refresh failed: " + error.message);
          },
        )
        .finally(() => {
          refreshing = null;
        });
      await refreshing;
    }
    return repositoryTarget(text, quote, {
      ...cfg,
      projectRepositories: known,
    });
  };
}

// Keep the checkout and all Git metadata outside other projects. The provider
// sees the selected tree and read-only Git metadata in its networkless sandbox.
async function scopedProject({
  repository,
  ticket,
  cfg,
  gh,
  git,
  credentials,
  makeAdapters,
}) {
  if (!Number.isSafeInteger(ticket) || ticket < 2 ** 52)
    throw Error("Invalid project assignment.");
  const org = cfg.gameRepoSlug.split("/")[0].toLowerCase();
  if (
    !identifier.test(repository) ||
    (repository.split("/")[0].toLowerCase() !== org && !cfg.projectUpstreams?.[repository.toLowerCase()])
  )
    throw Error("Repository is outside the configured organization.");
  const identity = await credentials();
  const options = (extra) => ({
    ...identity,
    ...extra,
    env: { ...identity.env, ...extra?.env },
  });
  const read = (args, extra) => gh(args, options(extra));
  const remoteGit = (args, extra) =>
    git(
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=keir-bot",
        "-c",
        "user.email=keir-bot@users.noreply.github.com",
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=!gh auth git-credential",
        ...args,
      ],
      options(extra),
    );
  const repo = JSON.parse(await read(["api", "repos/" + repository]));
  const studioFork = cfg.projectUpstreams?.[repository.toLowerCase()];
  if (studioFork) {
    const fork = JSON.parse(await read(["api", "repos/" + studioFork]));
    if (fork.owner?.login?.toLowerCase() !== org || fork.parent?.id !== repo.id)
      throw Error("GitHub did not confirm the registered studio fork.");
  }
  if (
    repo.full_name?.toLowerCase() !== repository.toLowerCase() ||
    (!studioFork && repo.owner?.login?.toLowerCase() !== org) ||
    repo.archived ||
    repo.disabled
  )
    throw Error("GitHub did not confirm an active repository with that name.");
  if (!Number.isSafeInteger(repo.id) || repo.id < 1)
    throw Error("GitHub did not return a repository ID.");
  const base = repo.default_branch;
  if (!base) throw Error("GitHub did not return a default branch.");
  await git(["check-ref-format", "--branch", base]);
  const root = path.join(
    cfg.worktreeRoot,
    "keir-repositories",
    String(repo.id),
    String(ticket),
  );
  const tree = path.join(root, "work"),
    meta = path.join(root, "git");
  let preparing;
  async function prepare() {
    if (fs.existsSync(path.join(root, "ready"))) return tree;
    fs.mkdirSync(path.dirname(root), { recursive: true, mode: 0o700 });
    const tmp = fs.mkdtempSync(root + "-");
    try {
      await remoteGit(
        [
          "clone",
          "--single-branch",
          "--branch",
          base,
          "--separate-git-dir=" + path.join(tmp, "git"),
          "https://github.com/" + repo.full_name + ".git",
          path.join(tmp, "work"),
        ],
        { timeoutMs: 300000 },
      );
      fs.writeFileSync(
        path.join(tmp, "work", ".git"),
        "gitdir: " + meta + "\n",
      );
      fs.writeFileSync(path.join(tmp, "ready"), base);
      fs.renameSync(tmp, root);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    return tree;
  }
  const checkout = async () => {
    try {
      return await (preparing ||= prepare());
    } finally {
      preparing = null;
    }
  };
  const scopedCfg = {
    ...cfg,
    gameRepoSlug: repo.full_name,
    gameRepo: tree,
    projectBase: base,
    publicForkBase: repo.private === false && repo.permissions?.push === false ? { id: repo.id, network: repo.source?.id || repo.id, name: repo.name } : null,
    worktreeRoot: root,
  };
  const adapters = makeAdapters({
    cfg: scopedCfg,
    gh: read,
    git: remoteGit,
    ticketCheckout: () => tree,
  });
  const branch = adapters.projectBranch;
  adapters.projectBranch = {
    ...branch,
    prepare: async (input) => {
      await checkout();
      return branch.prepare(input);
    },
  };
  const open = adapters.openPr;
  adapters.openPr = async (input) => {
    await checkout();
    return open(input);
  };
  adapters.projectCheckNames = async (branch) => {
    const rules = JSON.parse(
      await read([
        "api",
        "repos/" +
          repo.full_name +
          "/rules/branches/" +
          encodeURIComponent(branch),
      ]),
    );
    const query =
      "query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){branchProtectionRule{requiredStatusCheckContexts}}}}";
    const protection = JSON.parse(
      await read([
        "api",
        "graphql",
        "-f",
        "query=" + query,
        "-f",
        "owner=" + repo.owner.login,
        "-f",
        "name=" + repo.name,
        "-f",
        "ref=refs/heads/" + branch,
      ]),
    );
    const classic =
      protection.data.repository.ref?.branchProtectionRule
        ?.requiredStatusCheckContexts || [];
    return [
      ...new Set([
        ...classic,
        ...rules
          .filter((r) => r.type === "required_status_checks")
          .flatMap((r) =>
            r.parameters.required_status_checks.map((c) => c.context),
          ),
      ]),
    ];
  };
  adapters.mergeProjectPr = async (number, head, verify) => {
    const state = JSON.parse(
      await read([
        "pr",
        "view",
        String(number),
        "-R",
        repo.full_name,
        "--json",
        "headRefOid,state,isDraft,baseRefName,mergeStateStatus,reviewDecision",
      ]),
    );
    if (
      state.headRefOid !== head ||
      state.baseRefName !== base ||
      state.state !== "OPEN" ||
      state.isDraft ||
      state.mergeStateStatus !== "CLEAN" ||
      ["CHANGES_REQUESTED", "REVIEW_REQUIRED"].includes(state.reviewDecision)
    )
      throw Error(
        "The requested revision is not ready to merge under this repository's rules.",
      );
    if (repo.full_name.toLowerCase() === "lakesidegamedev/ahdgame" && base === "development") {
      const owner = repo.full_name.split("/")[0];
      const promotions = JSON.parse(await read([
        "api", `repos/${repo.full_name}/pulls?state=open&base=staging&head=${owner}:development`,
      ]));
      if (!Array.isArray(promotions)) throw Error("Could not verify the development promotion queue.");
      if (promotions.length)
        throw Object.assign(Error("The active promotion is holding the merge."), { waitingForPromotion: true });
    }
    await verify();
    const method = repo.allow_squash_merge
      ? "squash"
      : repo.allow_merge_commit
        ? "merge"
        : "rebase";
    const result = JSON.parse(
      await read([
        "api",
        "-X",
        "PUT",
        "repos/" + repo.full_name + "/pulls/" + number + "/merge",
        "-f",
        "sha=" + head,
        "-f",
        "merge_method=" + method,
      ]),
    );
    if (!result.merged || !/^[a-f0-9]{40}$/.test(result.sha))
      throw Error("GitHub has not confirmed the merge.");
    return { merged: true, commit: result.sha };
  };
  const entries = cfg.projectManifest && fs.existsSync(cfg.projectManifest)
    ? Object.values(JSON.parse(fs.readFileSync(cfg.projectManifest, "utf8")).entries || {})
    : [];
  const local = entries.find(entry => entry.category === "projects" &&
    entry.remote?.replace(/\.git$/, "").toLowerCase() === ("https://github.com/" + repo.full_name).toLowerCase());
  function installedModules(cwd) {
    const lockfile = dir => {
      const file = path.join(dir, "package-lock.json");
      const stat = fs.lstatSync(file, {throwIfNoEntry:false});
      if (stat?.isFile() && stat.size < 16 * 1024 * 1024) return fs.readFileSync(file);
    };
    const lock = lockfile(cwd);
    if (!lock) return;
    const digest = require("node:crypto").createHash("sha256").update(lock).digest("hex");
    const cache = path.join(cfg.worktreeRoot,"keir-repositories",String(repo.id),"dependencies",digest);
    for (const dir of [tree, local?.path, cache]) {
      if (!dir || dir === cwd) continue;
      const modules = path.join(dir, "node_modules");
      if (fs.lstatSync(modules,{throwIfNoEntry:false})?.isDirectory() && lockfile(dir)?.equals(lock))
        return modules;
    }
  }
  return {
    cfg: scopedCfg,
    installedModules,
    adapters,
    checkout,
    gitView: () => ({ tree, meta, objects: path.join(meta, "objects") }),
  };
}
module.exports = {
  repositoryTarget,
  repositoryNames,
  registeredUpstreams,
  repositoryResolver,
  scopedProject,
};
