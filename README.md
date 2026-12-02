# prompt-master

A Claude Code mod that turns a short, rough prompt into a clear, structured prompt before it is sent to Claude.
A bar above the prompt box holds a **Prompt Master** button and an **ON/OFF** toggle; `/prompt-master` opens the same flow.
It reads your draft, asks 2–3 short clarifying questions in your language (Georgian included, polite "თქვენ" form), then
rewrites it into Role / Task / Context / Output Format. You review it and choose **Send to Claude**, **Edit** or **Cancel**;
nothing is sent without your approval.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install prompt-master --marketplace alexander-sich/prompt-master
```
