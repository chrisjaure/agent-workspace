---
tags:
  - research-index
---

# Research

Working research for this repo's SilverBullet experiment. Drafts and evidence live here; concluded findings graduate to the repo record (`docs/research/`, ADRs, TODO) per [[Protocol]].

${query[[from p = index.pages("research") order by p.name desc select {Page = markdown.link(p), Status = p.status, Started = p.started}]]}
