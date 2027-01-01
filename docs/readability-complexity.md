# Zedbee Readability Complexity

> **Migration warning:** Zedbee Readability Complexity is an original metric. It is not Sonar Cognitive Complexity and does not claim score parity. Teams migrating from Sonar will see different numbers and must recalibrate their thresholds before blocking commits.

Zedbee reports one readability score for every function, method, constructor,
accessor, and arrow or function expression. Function boundaries reset both the
score and nesting depth, so a nested function never increases its owner's
score.

## Scoring contract

- A decision contributes `1 + current decision nesting`.
- `if`, loops, `switch`, `catch`, and conditional (`?:`) expressions are
  decisions.
- An `else if` contributes one decision without inheriting an extra nesting
  level from the preceding `if`.
- Each contiguous same-operator logical segment contributes one. Changing from
  `&&` to `||` starts another segment.

These examples are normative:

- `function f(){ if (a) { if (b) work(); } }` scores **3**: the outer
  decision adds 1 and the nested decision adds 2.
- `function f(){ return a && b || c; }` scores **2**: the `&&` and `||`
  segments each add 1.
- `function f(){ try { work(); } catch { recover(); } }` scores **1**: the
  catch path adds 1.

Cyclomatic complexity is a separate metric produced by ESLint's core
`complexity` rule. Zedbee compares the complete baseline and staged values for
the same canonical syntax entity. Central attribution reports a blocking
finding only when the entity intersects the staged change and the configured
limit policy says the metric crossed or worsened above its threshold. Existing
debt and metrics on unchanged entities remain visible as unstaged observations,
not commit-blocking findings.

## Python scoring

With Python checks enabled using `zedbee python install`, Zedbee parses Python syntax and
reports a separate score for each function and lambda. Function and lambda
boundaries reset nesting. Each `if`, `elif`, `for`, `while`, `except`, `match`,
conditional expression, and comprehension `for` or `if` contributes one plus
its current decision nesting. An `elif` is at the same depth as its `if`.
Contiguous `and` or `or` segments contribute one each, independent of nesting;
switching operators starts a new segment. A `match` counts once, rather than once
per `case`. Comprehension clauses are counted in order, increasing depth for
subsequent clauses. Strings and comments never contribute decisions.

For example, `if a: if b: ...` scores **3**; `if a and b or c: ...`
scores **3**; and `try: ... except Error: ...` scores **1**. Nested
functions are scored independently. Ruff supplies Python cyclomatic complexity,
which is a separate metric, and decides whether syntax is valid. A few valid
forms, such as `with (a or b) as c`, can still leave both complexity checks
incomplete for a file. Scores are compared over complete function ranges;
changes to existing debt block only when the configured threshold policy treats
the changed metric as a crossing or worsening.
