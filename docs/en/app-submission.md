# App Publishing & Catalog Submission Guide

<p><strong>English</strong> · <a href="../app-submission.md">简体中文</a></p>

> [!NOTE]
> **Catalog Submissions Are Open**  
> You can submit your open-source HarmonyOS app or Atomic Service in two ways:
> - **Via Web Issue Forms**: Open a structured submission Issue on **[GitHub Issues](https://github.com/frankShan001/HesperCraft/issues)** or **[GitCode Issues](https://gitcode.com/shansjl/HesperCraft/issues)** (both repositories are processed on a daily schedule and kept in sync).
> - **Directly from Courier on Your Phone**: Open **`My Apps → App Details → Publish & Submit`** (`我的应用 → 应用详情 → 发布与收录`).  
>
> Official listing status is reflected in [`apps/catalog.json`](../../apps/catalog.json) and in Courier's **Discover** (`应用发现`) tab after refresh.

> [!IMPORTANT]
> **Prerequisites**: Your source repository must be **publicly accessible over HTTPS**, and the submitter must be the repository owner or a member with write access. You only provide the repository URL and target revision — **no manual catalog JSON writing is required**!  
> *(Note: One-tap submission inside the Courier mobile app currently connects directly to GitCode public repositories; if your repository is hosted on GitHub, submit using the [GitHub Issue Form](https://github.com/frankShan001/HesperCraft/issues/new/choose).)*

---

## 1. How to Submit a Catalog Request

### 1.1 Pick the Matching Form

Open one Issue per formal request on [GitHub Issues](https://github.com/frankShan001/HesperCraft/issues/new/choose), [GitCode Issues](https://gitcode.com/shansjl/HesperCraft/issues), or via Courier (for bugs or feature suggestions about HesperCraft itself, choose **Feedback & Issues** / `问题与建议`):

| Form | When to Use | Required Fields |
| :--- | :--- | :--- |
| **App Submission (Initial)** (`首次收录`) | Share a new HarmonyOS app or Atomic Service in the public catalog | `Source Repository`, `Target Revision` (plus `Project Subdirectory` for multi-project repos) |
| **App Withdrawal** (`撤回收录`) | Remove a previously listed project from the public catalog | `Source Repository`, `Project Subdirectory`, optional withdrawal notes |

> [!TIP]
> Requests are parsed from the **structured form fields in the Issue body**, not the Issue title — ordinary discussion Issues are never misclassified as catalog submissions.

### 1.2 Field Guidelines

| Field | Specification |
| :--- | :--- |
| **`Source Repository` (`源码仓库`)** | Publicly reachable HTTPS Git URL. **Never** embed usernames, passwords, or Personal Access Tokens in the URL. |
| **`Target Revision` (`目标版本`)** | Release tag, branch, or full commit SHA. Approved listings are always pinned to an immutable Git commit SHA. |
| **`Project Subdirectory` (`工程目录`)** | Relative path to the HarmonyOS project inside the repository. Enter `.` for the repository root (or leave blank for single-project repos); submit each subdirectory separately for monorepos (e.g., `apps/timer/`, `apps/notes/`). |
| **`Additional Notes` (`补充说明`)** | Optional highlights, gameplay tips, or device/API requirements. |

> [!TIP]
> App titles, summaries, version info, compatibility metadata, icons, and feature highlights are extracted automatically from your project configuration files and `README`. Having a clear `README`, real screenshots, and an open-source `LICENSE` file in your repository produces the best listing presentation.

### 1.3 Tracking Progress & Updating a Pending Request

1. **Check status**: View live status on your original GitHub / GitCode Issue thread (or under **`My Apps → Feedback & Submissions`** in Courier for in-app GitCode submissions).
2. **Follow up in the same Issue** (no need to open a duplicate Issue while pending):
   - **Reply with clarifications**: Comment directly on the Issue thread.
   - **Update repository, subpath, or revision**: Edit the structured fields in the original Issue body and leave a short comment noting what changed (for example, if you added a `LICENSE` file in a new commit, update **Target Revision** to the new commit SHA).
3. **Listing live**: Once approved and synced, refresh **Discover** (`应用发现`) in Courier to see your project!
4. **Withdrawal behavior**: Withdrawn entries are removed from `apps/catalog.json` so new users no longer see them, without remotely uninstalling copies already built and installed on users' phones.

> [!WARNING]
> **Never Upload Secrets or Pre-Built Binaries**  
> Author attribution comes from the repository's owning user or organization namespace. **Never** commit or paste pre-built binaries (`HAP`), AGC credentials, certificates, `.p7b` debug profiles, private keys, device UDIDs, or private logs into your repository or Issue form. Every user compiles and signs from source inside their own Personal Workshop.

---

## 2. How `apps/catalog.json` Works

HesperCraft distributes its unified public catalog directly via Git in [`apps/catalog.json`](../../apps/catalog.json) — requiring no always-on maintainer catalog server or custom domain (while remaining compatible with custom HTTPS catalog URLs).

> [!NOTE]
> **Automatic Detection of Standard Apps vs. Atomic Services**  
> Before building, each Personal Workshop automatically detects whether a pinned source project is a standard HarmonyOS app or an **Atomic Service** (`bundleType`), verifies consistency across `AppScope` and module manifests, and runs the corresponding AGC provisioning and SDK signature checks (Atomic Services receive an AGC-assigned bundle ID and debug profile under the user's own account; conflicting project manifests abort safely without rewriting source).

### Workshop Catalog Feed Configuration

The official public catalog is maintained across the synchronized official repositories (`shansjl/HesperCraft` on GitCode and `frankShan001/HesperCraft` on GitHub). Freshly deployed workshops default to the public token-free raw feed URL:

```dotenv
FACTORY_CATALOG_URL=https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/apps/catalog.json
```

*(Deployments outside Mainland China can also point `FACTORY_CATALOG_URL` to `https://raw.githubusercontent.com/frankShan001/HesperCraft/main/apps/catalog.json` if desired.)*

Search, category filtering, and pagination run locally on your Personal Workshop with automatic offline caching — if upstream Git is temporarily unreachable, Courier continues serving your cached catalog with a staleness notice.

### Catalog Schema Overview

`apps/catalog.json` uses a `{ "version": 1, "entries": [...] }` envelope where each approved entry records:
- Project ID, display name, summary, and feature/technical highlights;
- Public source repository URL, project subdirectory, and pinned `commit` SHA;
- Open-source license, declared permissions, and the commit-bound inspection summary.

It contains **only** approved public catalog metadata — never credentials, device identifiers, or signing materials.
