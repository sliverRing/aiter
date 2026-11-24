use crate::contracts::PromptSnippet;

struct BuiltinSnippetDef<'a> {
    id: &'a str,
    trigger: &'a str,
    title: &'a str,
    body: &'a str,
}

const DEFS: &[BuiltinSnippetDef<'_>] = &[
    BuiltinSnippetDef {
        id: "builtin-plan",
        trigger: "plan",
        title: "先出方案再动手",
        body: "当前分支：{{branch}}\n请先阅读相关上下文并给出实现方案与关键风险评估，确认后再修改代码。",
    },
    BuiltinSnippetDef {
        id: "builtin-review",
        trigger: "review",
        title: "审阅当前 Git 变更",
        body: "请基于分支 {{branch}} 的以下变更文件进行 Code Review，重点检查边界条件与回归风险：\n{{changedFiles}}",
    },
    BuiltinSnippetDef {
        id: "builtin-fix",
        trigger: "fix",
        title: "定位并修复当前文件问题",
        body: "请检查 {{relPath}} 的根因并给出最小化修复方案，保留原有公共接口兼容性。",
    },
    BuiltinSnippetDef {
        id: "builtin-test",
        trigger: "test",
        title: "补充单元与边界测试",
        body: "请为近期改动文件补充单元测试与边界用例覆盖并运行验证：\n{{changedFiles}}",
    },
    BuiltinSnippetDef {
        id: "builtin-refactor",
        trigger: "refactor",
        title: "重构并保持行为不变",
        body: "请重构 {{relPath}} 以消除重复逻辑并降低圈复杂度，严格保持外部行为与类型契约不变。",
    },
];

pub fn builtin_snippets() -> Vec<PromptSnippet> {
    DEFS.iter()
        .map(|def| PromptSnippet {
            id: def.id.to_string(),
            trigger: def.trigger.to_string(),
            title: def.title.to_string(),
            body: def.body.to_string(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    #[test]
    fn builtin_snippets_have_unique_ids_triggers_and_nonempty_fields() {
        let snippets = builtin_snippets();
        assert_eq!(snippets.len(), 5);
        let mut ids = HashSet::new();
        let mut triggers = HashSet::new();

        for item in &snippets {
            assert!(ids.insert(item.id.as_str()));
            assert!(triggers.insert(item.trigger.as_str()));
            assert!(!item.title.trim().is_empty());
            assert!(!item.body.trim().is_empty());
        }
    }
}
