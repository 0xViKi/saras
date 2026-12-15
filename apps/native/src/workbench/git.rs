//! Workbench side of the Git panel: diff tabs and Git commands.

use super::*;
use saras_git::GitBranch;

/// A row of the branch switcher.
#[derive(Clone, Debug, PartialEq)]
pub enum BranchItem {
    Existing(GitBranch),
    Create(String),
}

/// Branches matching `query` (local first), plus "create" when the query
/// names no local branch.
pub(super) fn branch_items(query: &str, all: &[GitBranch]) -> Vec<BranchItem> {
    let q = query.trim();
    let lower = q.to_lowercase();
    let mut items: Vec<BranchItem> = all
        .iter()
        .filter(|b| lower.is_empty() || b.name.to_lowercase().contains(&lower))
        .cloned()
        .map(BranchItem::Existing)
        .collect();
    items.sort_by_key(|i| match i {
        BranchItem::Existing(b) => (b.remote, !b.current),
        BranchItem::Create(_) => (true, true),
    });
    if !q.is_empty()
        && !q.contains(char::is_whitespace)
        && !all.iter().any(|b| !b.remote && b.name == q)
    {
        items.push(BranchItem::Create(q.to_string()));
    }
    items
}

pub(super) fn branch_row(item: &BranchItem) -> CommandItem {
    let (label, detail): (String, String) = match item {
        BranchItem::Existing(b) => (
            if b.current {
                format!("● {}", b.name)
            } else {
                b.name.clone()
            },
            if b.remote {
                format!("remote · {}", b.subject)
            } else {
                b.subject.clone()
            },
        ),
        BranchItem::Create(n) => (
            format!("+ Create branch {n}"),
            "from the current commit".into(),
        ),
    };
    CommandItem::new().label(label.clone()).child(move |_, cx| {
        let muted = cx.theme().muted_foreground;
        div()
            .w_full()
            .flex()
            .justify_between()
            .gap_4()
            .child(div().flex_none().child(label.clone()))
            .child(
                div()
                    .min_w_0()
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .text_xs()
                    .text_color(muted)
                    .child(detail.clone()),
            )
    })
}

impl Workbench {
    pub(super) fn update_git_folder(&mut self, cx: &mut Context<Self>) {
        let folder = self.explorer.as_ref().map(|e| e.root.clone());
        let git_path = self.settings.git_path.clone();
        self.git
            .update(cx, |g, cx| g.set_folder(folder, &git_path, cx));
    }

    pub(super) fn show_git(&mut self, _: &ShowGit, window: &mut Window, cx: &mut Context<Self>) {
        self.show_sidebar = true;
        self.side_panel = SidePanel::Git;
        self.git.update(cx, |g, cx| {
            g.refresh(cx);
            g.focus_message(window, cx);
        });
        self.persist_session(cx);
        cx.notify();
    }

    pub(super) fn git_switch_branch(
        &mut self,
        _: &GitSwitchBranch,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(repo) = self.git.read(cx).repo() else {
            self.flash("Open a trusted Git repository first.".into());
            cx.notify();
            return;
        };
        cx.spawn_in(window, async move |this, cx| {
            let r = cx.background_spawn(async move { repo.branches() }).await;
            let _ = this.update_in(cx, |this, window, cx| match r {
                Ok(all) => {
                    let state = cx.new(|cx| CommandState::new(window, cx));
                    state.update(cx, |s, cx| s.focus(window, cx));
                    let items = branch_items("", &all);
                    this.overlay = Some(Overlay::Branches { state, all, items });
                    cx.notify();
                }
                Err(e) => {
                    this.flash(format!("Git: {e}"));
                    cx.notify();
                }
            });
        })
        .detach();
    }

    pub(super) fn refresh_branch_items(&mut self, cx: &mut Context<Self>) {
        let Some(Overlay::Branches { state, all, .. }) = &self.overlay else {
            return;
        };
        let query = state.read(cx).query(cx).to_string();
        let new_items = branch_items(&query, all);
        if let Some(Overlay::Branches { items, .. }) = &mut self.overlay {
            *items = new_items;
        }
        cx.notify();
    }

    pub(super) fn git_commit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.show_sidebar = true;
        self.side_panel = SidePanel::Git;
        self.git.update(cx, |g, cx| g.commit(window, cx));
        cx.notify();
    }

    pub(super) fn git_remote(&mut self, op: Remote, cx: &mut Context<Self>) {
        self.show_sidebar = true;
        self.side_panel = SidePanel::Git;
        self.git.update(cx, |g, cx| g.remote(op, cx));
        cx.notify();
    }

    pub(super) fn on_git_event(
        &mut self,
        ev: &GitEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match ev {
            GitEvent::Diff {
                label,
                path,
                old,
                new,
            } => {
                let view = cx.new(|cx| DiffView::new(label.clone(), old.clone(), new.clone(), cx));
                // One diff tab per file: replace an older one.
                let existing = self
                    .docs
                    .iter()
                    .position(|d| matches!(&d.body, Body::Diff(_, p) if p == path));
                let doc = Doc {
                    path: None,
                    untitled: 0,
                    body: Body::Diff(view, path.clone()),
                    pinned: false,
                };
                let ix = match existing {
                    Some(ix) => {
                        self.docs[ix] = doc;
                        ix
                    }
                    None => {
                        self.docs.push(doc);
                        self.docs.len() - 1
                    }
                };
                self.activate(ix, window, cx);
            }
            GitEvent::OpenFile(path) => {
                self.open_path(path, window, cx);
            }
            GitEvent::Message(m) => {
                self.flash(m.clone());
                cx.notify();
            }
            GitEvent::Changed => cx.notify(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // `gpui_kit::*` brings GPUI's own `test` attribute into scope.
    use core::prelude::v1::test;

    fn b(name: &str, remote: bool, current: bool) -> GitBranch {
        GitBranch {
            name: name.into(),
            full_ref: String::new(),
            remote,
            current,
            upstream: None,
            hash: String::new(),
            time: 0,
            subject: String::new(),
        }
    }

    #[test]
    fn branch_items_put_local_first_and_offer_create() {
        let all = [
            b("origin/main", true, false),
            b("dev", false, false),
            b("main", false, true),
        ];
        let names = |items: Vec<BranchItem>| -> Vec<String> {
            items
                .into_iter()
                .map(|i| match i {
                    BranchItem::Existing(b) => b.name,
                    BranchItem::Create(n) => format!("+{n}"),
                })
                .collect()
        };
        assert_eq!(
            names(branch_items("", &all)),
            ["main", "dev", "origin/main"]
        );
        assert_eq!(
            names(branch_items("mai", &all)),
            ["main", "origin/main", "+mai"]
        );
        assert_eq!(names(branch_items("main", &all)), ["main", "origin/main"]);
        assert_eq!(names(branch_items("two words", &all)), Vec::<String>::new());
    }
}
