"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const sha = /^[a-f0-9]{40}$/;
const slug = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// Host-owned git metadata, separate from the model-writable files. The broker
// never accepts a remote URL, refspec, filesystem path, or credential from the model.
function projectBranch({ cfg, gh, git, credentials }) {
  const repository = cfg.gameRepoSlug;
  const get = async (route) =>
    JSON.parse(await gh(["api", "-X", "GET", route]));
  async function current(number) {
    if (!Number.isSafeInteger(number) || number <= 0)
      throw Error("Invalid PR number.");
    return get(`repos/${repository}/pulls/${number}`);
  }
  async function validate(input, write = false) {
    const { ticket, number, head } = input;
    if (!Number.isSafeInteger(ticket) || ticket < 2 ** 52 || !sha.test(head))
      throw Error("Invalid assignment or revision.");
    const pr = await current(number);
    if (
      pr.base.repo.full_name.toLowerCase() !== repository.toLowerCase() ||
      pr.head.sha !== head
    )
      throw Error(
        "The PR revision changed. Read the current PR and review it again.",
      );
    if (!write) return pr;
    const dest = pr.head.repo?.full_name,
      branch = pr.head.ref;
    if (
      pr.state !== "open" ||
      pr.base.ref !== (cfg.projectBase || "development") ||
      !slug.test(dest || "") ||
      !branch ||
      ["main", "master", "development", "staging", "production"].includes(
        branch,
      ) ||
      /^(?:refs\/|turn-worker\/|release\/)/.test(branch)
    )
      throw Error("The target is not an open feature branch into the configured base.");
    if (dest !== repository && !pr.maintainer_can_modify)
      throw Error("The fork author has disabled maintainer edits.");
    if (pr.head.repo.default_branch === branch)
      throw Error("The head is the repository's default branch.");
    await git(["check-ref-format", "refs/heads/" + branch]);
    return pr;
  }
  function paths({ ticket, number, head, baseHead }) {
    const root = path.join(
      cfg.worktreeRoot,
      "keir-project-branches",
      String(ticket),
      String(number),
      baseHead ? head + "-with-" + baseHead : head,
    );
    return {
      root,
      meta: path.join(root, "git"),
      tree: path.join(root, "work"),
    };
  }
  function cmd({ meta, tree }, args, options) {
    return git(
      [
        "--git-dir=" + meta,
        "--work-tree=" + tree,
        "-c",
        "core.bare=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      options,
    );
  }
  async function prepare(input) {
    const pr = await validate(input);
    if (input.baseHead && !sha.test(input.baseHead)) throw Error("Invalid base revision.");
    const dest = paths(input),
      { root, meta, tree } = dest;
    if (!fs.existsSync(path.join(root, "ready"))) {
      // Only a fully prepared checkout is published. Preserve edits on retries.
      fs.mkdirSync(path.dirname(root), { recursive: true, mode: 0o700 });
      const tmp = fs.mkdtempSync(root + "-");
      try {
        const working = {
          meta: path.join(tmp, "git"),
          tree: path.join(tmp, "work"),
        };
        fs.mkdirSync(working.tree);
        await git(["init", "--bare", "--template=", working.meta]);
        const common = (
          await git([
            "-C",
            cfg.gameRepo,
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
          ])
        ).trim();
        const objects = path.join(common, "objects");
        fs.writeFileSync(
          path.join(working.meta, "objects/info/alternates"),
          objects + "\n",
        );
        await cmd(working, [
          "fetch",
          "--no-tags",
          "https://github.com/" + repository + ".git",
          "refs/pull/" + input.number + "/head",
        ]);
        const fetched = (
          await cmd(working, ["rev-parse", "FETCH_HEAD"])
        ).trim();
        if (fetched !== input.head)
          throw Error("The PR changed during checkout.");
        await cmd(working, ["checkout", "--detach", fetched]);
        if (input.baseHead) {
          await cmd(working, ["fetch","--no-tags","https://github.com/" + repository + ".git","refs/heads/" + pr.base.ref]);
          if ((await cmd(working,["rev-parse","FETCH_HEAD"])).trim() !== input.baseHead)
            throw Error("The base changed during checkout.");
          try {
            await cmd(working,["-c","user.name=keir-bot","-c","user.email=keir-bot@users.noreply.github.com",
              "merge","--no-ff","--no-commit",input.baseHead],{cwd:working.tree});
          } catch (error) {
            if (!(await cmd(working,["diff","--name-only","--diff-filter=U"])).trim()) throw error;
          }
          if (!fs.existsSync(path.join(working.meta,"MERGE_HEAD")))
            throw Error("The PR already includes this base. Use the ordinary checkout.");
        }
        fs.writeFileSync(
          path.join(working.tree, ".git"),
          "gitdir: " + meta + "\n",
        );
        const modules = path.join(cfg.gameRepo, "node_modules");
        if (
          !cfg.projectBase && fs.existsSync(modules) &&
          !fs.existsSync(path.join(working.tree, "node_modules"))
        )
          fs.symlinkSync(modules, path.join(working.tree, "node_modules"));
        fs.writeFileSync(path.join(tmp, "ready"), objects);
        fs.renameSync(tmp, root);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
    return {
      tree,
      meta,
      objects: fs.readFileSync(path.join(root, "ready"), "utf8"),
      ...(input.baseHead ? {conflicts:(await cmd(dest,["diff","--name-only","--diff-filter=U","-z"])).split("\0").filter(Boolean)} : {}),
    };
  }
  async function publish(input, check) {
    const pr = await validate(input, true),
      dir = paths(input);
    if (!fs.existsSync(path.join(dir.root, "ready")))
      throw Error("Open this revision in the workspace first.");
    // Create a commit with the requested revision as its sole parent. Never
    // force a divergent update, including on an author-owned fork.
    if (input.baseHead && (!sha.test(input.baseHead) ||
        fs.readFileSync(path.join(dir.meta,"MERGE_HEAD"),"utf8").trim() !== input.baseHead))
      throw Error("The selected merge base changed.");
    // Glob exclusions also skip the ignored dependency symlink on newer Git.
    await cmd(dir, ["add", "-A", "--", ".", ":(exclude,glob)**/node_modules", ":(exclude,glob)**/node_modules/**"], {
      cwd: dir.tree,
    });
    const tree = (await cmd(dir, ["write-tree"])).trim();
    if (input.baseHead) await cmd(dir,["-c","core.whitespace=-blank-at-eol,-blank-at-eof,-space-before-tab","diff","--cached","--check",input.baseHead]);
    if (!input.baseHead && tree === (await cmd(dir, ["rev-parse", input.head + "^{tree}"])).trim())
      throw Error("There are no edits to publish.");
    const commit = (
      await cmd(dir, [
        "-c",
        "user.name=keir-bot",
        "-c",
        "user.email=keir-bot@users.noreply.github.com",
        "commit-tree",
        tree,
        "-p",
        input.head,
        ...(input.baseHead ? ["-p",input.baseHead] : []),
        "-m",
        input.title,
      ])
    ).trim();
    const options = await credentials();
    await validate(input, true);
    await check();
    const ref = "refs/heads/" + pr.head.ref;
    await cmd(
      dir,
      [
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=!gh auth git-credential",
        "push",
        "--force-with-lease=" + ref + ":" + input.head,
        "https://github.com/" + pr.head.repo.full_name + ".git",
        commit + ":" + ref,
      ],
      options,
    );
    const updated = await current(input.number);
    if (updated.head.sha !== commit)
      throw Error("GitHub has not confirmed the pushed commit on the PR.");
    return { url: updated.html_url, commit };
  }
  async function updateBody(input, check) {
    const pr = await validate(input, true);
    if (
      crypto
        .createHash("sha256")
        .update(pr.body || "")
        .digest("hex") !== input.expectedBodyHash
    )
      throw Error("PR description changed. Read it again.");
    if (!input.body || input.body.length > 20000)
      throw Error("Invalid PR description.");
    const disclosures = (body) =>
      [
        ...String(body).matchAll(
          /^##+\s+Conflict of interest[^\n]*\n([\s\S]*?)(?=^##|$(?![\s\S]))/gim,
        ),
      ].flatMap((section) =>
        section[1]
          .split("\n")
          .filter((l) => /^\s*[-*]\s*\[x\]/i.test(l))
          .map((l) => l.trim()),
      );
    const section = (body) =>
      /^##+\s+Conflict of interest[^\n]*\n([\s\S]*?)(?=^##|$(?![\s\S]))/im
        .exec(body || "")?.[1]
        ?.trim();
    const botDisclosure = require("../operator/prdisclosure").DISCLOSURE.trim();
    const ownDisclosure = pr.user?.login === "keir-bot" &&
      String(input.body).includes(botDisclosure) &&
      JSON.stringify(disclosures(input.body)) === JSON.stringify(disclosures(botDisclosure));
    if (
      !ownDisclosure && ((section(pr.body) && section(pr.body) !== section(input.body)) ||
      JSON.stringify(disclosures(pr.body)) !==
        JSON.stringify(disclosures(input.body)))
    )
      throw Error(
        "Only the author may change their personal disclosure selection.",
      );
    const opts = await credentials();
    await check();
    const latest = await validate(input, true);
    if ((latest.body || "") !== (pr.body || ""))
      throw Error("The PR description changed.");
    const updated = JSON.parse(
      await gh(
        [
          "api",
          "-X",
          "PATCH",
          `repos/${repository}/pulls/${input.number}`,
          "--input",
          "-",
        ],
        { ...opts, input: JSON.stringify({ body: input.body }) },
      ),
    );
    if (updated.body !== input.body)
      throw Error("GitHub did not confirm the PR description.");
    return { url: pr.html_url };
  }
  return { prepare, publish, updateBody };
}
module.exports = { projectBranch };
