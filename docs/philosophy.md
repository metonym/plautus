# Philosophy

Plautus exists because good UI advice does not enforce itself.
A skill, a guideline, and a code review all ask the next person
or the next agent to remember.
A rule in the test run does not ask.
It measures the page as built and fails the build,
with the reason attached.
Everything below follows from that one move.

## Only what can be measured

A rule here measures geometry and computed styles in a settled page:
boxes, ink, colors, spacing, order, stillness.
If a judgement cannot be reduced to numbers a browser reports,
it is not a rule, however true it is.
Hierarchy that feels right, copy that sounds on-brand,
motion that feels alive: real qualities, and out of scope.
Pretending to check them would produce a number that looks like rigour
and answers nothing.
The boundary is the point: what passes these rules has provably met
them, and what they don't cover is named as uncovered,
never implied covered.

## Every rule traces to a principle

Each rule carries its principle's name, its source,
and the cost of breaking it: in `RULE_PRINCIPLES`,
in `plautus why <rule>`, and as the last line of every failure message.
A rule without a source does not ship,
and a rule whose principle stops mattering is deleted,
not deprecated into silence.
Disagreement therefore has somewhere to go:
the option values in your config, argued in the open,
rather than a local edit that quietly opts out.

## Fail closed

A check that cannot measure must not pass.
A rule whose scope holds nothing fails,
so a selector that stopped matching cannot read as success.
A missing baseline fails in CI instead of writing itself a pass
that run.
An unavailable measurement is reported unavailable, never as zero.
Content a page cannot show us
(a closed shadow root, a cross-origin frame) is skipped
and said to be skipped, not silently counted as clean.

## Determinism over sleeps

Pages are settled and frozen before they are measured,
so the same page measures the same way on every run
and every machine that shares its fonts.
Baselines are kept per browser and platform because rasterization
genuinely differs; pretending otherwise would trade flaky failures for
false confidence.
One evaluation in the page writes paths, ink boxes, and hit tests once,
so every rule reads the same page the same way.

## Built for the reader who runs it

Most runs are read by an agent first.
Findings carry a stable `kind` and `path` that mean the same thing
everywhere, a message with the measured numbers,
and the principle at the end.
Output comes in human, agent, and JSON shapes from one finding,
errors included, so a person and a program read the same facts.
The package itself carries no runtime dependencies and loads its browser
stack only when a command needs it: the check stays obvious,
and the cost of asking why is one small command.

## Related

- [Design rules](rules.md)
- [Enforcing design](enforcing.md)
- [CLI](cli.md)
