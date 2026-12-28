// Workspace concept map client: layout, focus links, inspector, pan/zoom.
// Provisional POC code: inlined into the generated HTML by build.mjs.
// Edit here, then run: node docs/research/concept-map/build.mjs
(function () {
	"use strict";
	var SVGNS = "http://www.w3.org/2000/svg";
	var graph = JSON.parse(document.getElementById("graph-data").textContent);
	var conceptData = JSON.parse(
		document.getElementById("concept-data").textContent,
	);
	var instanceData = JSON.parse(
		document.getElementById("instance-data").textContent,
	);
	var concepts = conceptData.concepts,
		STATIC_SPECS = conceptData.staticSpecs;
	var OWNER_CONCEPT = conceptData.ownerConcept,
		CARD_DIM = instanceData.cardDim;
	var MCP_EXPOSED = instanceData.mcpExposed || [];
	var MCP_TOOL_IDS = MCP_EXPOSED.map(function (t) {
		return "tool:" + t.piTool;
	});
	var nodeById = {},
		conceptById = {},
		ownerConceptOf = {};
	graph.nodes.forEach(function (n) {
		nodeById[n.id] = n;
		ownerConceptOf[n.id] = OWNER_CONCEPT[n.type];
	});
	concepts.forEach(function (c) {
		conceptById[c.id] = c;
	});

	var COL_X = { 1: 24, 2: 392, 3: 760, 4: 1128 };
	var COL_ORDER = {
		1: ["agent-definition"],
		2: ["skill", "model"],
		3: ["tool", "command", "harness"],
		4: [],
	};
	var CHILDREN_OF = {
		"agent-definition": ["root:agent"].concat(
			graph.nodes
				.filter(function (n) {
					return n.type === "definition";
				})
				.sort(function (a, b) {
					return a.name.localeCompare(b.name);
				})
				.map(function (n) {
					return n.id;
				}),
		),
		skill: graph.nodes
			.filter(function (n) {
				return n.type === "skill" && n.detail.origin === "workspace";
			})
			.sort(function (a, b) {
				return a.label.localeCompare(b.label);
			})
			.map(function (n) {
				return n.id;
			})
			.concat(
				graph.nodes
					.filter(function (n) {
						return n.type === "skill" && n.detail.origin !== "workspace";
					})
					.map(function (n) {
						return n.id;
					}),
			),
		model: graph.nodes
			.filter(function (n) {
				return n.type === "model";
			})
			.sort(function (a, b) {
				return (
					(b.detail.referencedCount || 0) - (a.detail.referencedCount || 0) ||
					a.label.localeCompare(b.label)
				);
			})
			.map(function (n) {
				return n.id;
			}),
		tool: graph.nodes
			.filter(function (n) {
				return n.type === "tool" && MCP_TOOL_IDS.indexOf(n.id) < 0;
			})
			.sort(function (a, b) {
				return (
					(b.summary.declaredByCount || 0) - (a.summary.declaredByCount || 0) ||
					a.name.localeCompare(b.name)
				);
			})
			.map(function (n) {
				return n.id;
			})
			.concat(["mcp:parallel-mcp-custom"])
			.concat(MCP_TOOL_IDS),
		command: graph.nodes
			.filter(function (n) {
				return n.type === "command";
			})
			.sort(function (a, b) {
				return a.label.localeCompare(b.label);
			})
			.map(function (n) {
				return n.id;
			}),
		harness: graph.nodes
			.filter(function (n) {
				return n.type === "extension";
			})
			.map(function (n) {
				return n.id;
			})
			.concat(
				graph.nodes
					.filter(function (n) {
						return n.type === "package";
					})
					.map(function (n) {
						return n.id;
					}),
			),
	};
	var BAR_LABELS = {
		"agent-definition": [
			"6 definitions + root agent",
			"6 definitions + root agent",
		],
		skill: ["7 workspace + 1 private skills", "8 skill cards"],
		model: ["13 models (6 in use)", "13 model cards"],
		tool: [
			"12 tools (3 via MCP) + 1 MCP server",
			"12 tools (3 via MCP) + 1 MCP server",
		],
		command: [
			graph.nodes.filter(function (n) {
				return n.type === "command";
			}).length + " commands",
			"command cards",
		],
		harness: [
			graph.nodes.filter(function (n) {
				return n.type === "extension";
			}).length +
				" extensions + " +
				graph.nodes.filter(function (n) {
					return n.type === "package";
				}).length +
				" packages",
			"harness cards",
		],
	};

	var WS_SKILL_IDS = CHILDREN_OF.skill.filter(function (id) {
		return nodeById[id].detail.origin === "workspace";
	});
	function wsSkillName(n) {
		return (n.detail && n.detail.skillName) || n.name;
	}
	var WS_SKILLS = WS_SKILL_IDS.map(function (id) {
		return { id: id, name: wsSkillName(nodeById[id]) };
	});
	var MODEL_IDS = graph.nodes
		.filter(function (n) {
			return n.type === "model";
		})
		.map(function (n) {
			return n.detail.modelId;
		});
	var MCP_SERVERS = graph.nodes
		.filter(function (n) {
			return n.type === "mcp";
		})
		.map(function (n) {
			return n.detail.serverName;
		});
	function resolveWsSkillName(raw) {
		for (var i = 0; i < WS_SKILLS.length; i++) {
			var nm = WS_SKILLS[i].name;
			if (raw === nm || raw.endsWith("/" + nm)) return nm;
		}
		return null;
	}
	function effectiveSkillNames(d) {
		if (!d.skillsPresent)
			return WS_SKILLS.map(function (s) {
				return s.name;
			});
		return (d.skills || []).map(resolveWsSkillName).filter(Boolean);
	}
	var promptByDef = {};
	function promptStateFor(node) {
		var ps = promptByDef[node.id];
		if (!ps) {
			var d = node.detail;
			ps = promptByDef[node.id] = {
				action: "skills",
				skills: effectiveSkillNames(d),
				model: d.model,
				mcp: (d.mcp || []).slice(),
			};
		}
		return ps;
	}
	function isSimulating(defId) {
		if (state.selType !== "instance" || state.selId !== defId) return false;
		var node = nodeById[defId];
		if (!node || node.type !== "definition") return false;
		var a = promptStateFor(node).skills.slice().sort().join("\n");
		var b = effectiveSkillNames(node.detail).slice().sort().join("\n");
		return a !== b;
	}
	function simSkillIds(defId) {
		var ps = promptStateFor(nodeById[defId]);
		return WS_SKILLS.filter(function (s) {
			return ps.skills.indexOf(s.name) >= 0;
		}).map(function (s) {
			return s.id;
		});
	}

	// Default: only the Agent definition stack is open (root agent + 6 definitions); no focus, no arrows.
	var state = {
		selType: null,
		selId: null,
		expandedConcepts: { "agent-definition": true },
		tx: 0,
		ty: 0,
		k: 1,
	};

	var POS = {},
		CONCEPT_POS = {},
		BAR_POS = {};
	var MAP_W = 1120;
	var svg = document.getElementById("concept-svg");
	var viewport = document.getElementById("viewport");
	var staticG = document.getElementById("edges-static");
	var staticLabelsG = document.getElementById("edges-static-labels");
	var edgesDynamic = document.getElementById("edges-dynamic");
	var instEdges = document.getElementById("instance-edges");
	var inspector = document.getElementById("inspector");

	var esc = function (s) {
		return String(s == null ? "" : s)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	};
	var el = function (tag, attrs, text) {
		var e = document.createElementNS(SVGNS, tag);
		for (var k in attrs) e.setAttribute(k, attrs[k]);
		if (text != null) e.textContent = text;
		return e;
	};
	function placeGroup(id, x, y, visible) {
		var g = document.querySelector(
			'#instance-nodes .inst-node[data-id="' + id + '"]',
		);
		if (!g) return;
		g.setAttribute("transform", "translate(" + x + "," + y + ")");
		g.style.display = visible ? "" : "none";
	}

	function incidentEdges(id) {
		return graph.edges.filter(function (e) {
			return e.source === id || e.target === id;
		});
	}
	// Two-hop focus paths, tools only: continue one edge past an extension or
	// MCP intermediate in the same direction of travel (root -> extension ->
	// tool, researcher -> MCP server -> exposed tool, and the reverses).
	// provides-command second hops are excluded; commands stay one hop away
	// from their registering extension.
	function hop2Edges(id) {
		var out = [];
		incidentEdges(id).forEach(function (e1) {
			if (!focusEdgePasses(e1, id)) return;
			var fwd = e1.source === id;
			var mid = fwd ? e1.target : e1.source;
			var midNode = nodeById[mid];
			if (!midNode || (midNode.type !== "extension" && midNode.type !== "mcp"))
				return;
			incidentEdges(mid).forEach(function (e2) {
				if (e2 === e1 || !e2.explicit || e2.kind === "provides-command") return;
				var far;
				if (fwd) {
					if (e2.source !== mid) return;
					far = e2.target;
				} else {
					if (e2.target !== mid) return;
					far = e2.source;
				}
				if (far === id) return;
				var farNode = nodeById[far];
				if (!farNode || farNode.type === "package") return;
				out.push({ edge: e2, via: mid, far: far });
			});
		});
		return out;
	}
	function shortPkg(id) {
		var s = id.replace(/^package:/, "").replace(/^npm:/, "");
		var vat = s.lastIndexOf("@");
		if (vat > 0) s = s.slice(0, vat);
		if (s.charAt(0) === "@" && s.indexOf("/") >= 0)
			s = s.slice(s.indexOf("/") + 1);
		return s || id;
	}

	function computeLayout() {
		Object.keys(POS).forEach(function (k) {
			delete POS[k];
		});
		Object.keys(BAR_POS).forEach(function (k) {
			delete BAR_POS[k];
		});
		graph.nodes.forEach(function (n) {
			placeGroup(n.id, 0, 0, false);
		});

		var maxBottom = 800;
		var colBottoms = {};
		for (var col = 1; col <= 4; col++) {
			var cursor = 80;
			COL_ORDER[col].forEach(function (cid) {
				var cg0 = document.querySelector(
					'#concept-nodes .concept-box[data-id="' + cid + '"]',
				);
				if (cg0) cg0.style.display = "";
				var box = { x: COL_X[col], y: cursor, w: 336, h: 86 };
				CONCEPT_POS[cid] = box;
				conceptById[cid].box = box;
				var cg = document.querySelector(
					'#concept-nodes .concept-box[data-id="' + cid + '"]',
				);
				if (cg)
					cg.setAttribute(
						"transform",
						"translate(" + box.x + "," + box.y + ")",
					);
				cursor += 86;

				if (CHILDREN_OF[cid]) {
					var open = !!state.expandedConcepts[cid];
					var barRect = { x: box.x, y: cursor + 5, w: 336, h: 28 };
					BAR_POS[cid] = barRect;
					var bg = document.querySelector(
						'.stack-bar[data-concept-bar="' + cid + '"]',
					);
					bg.setAttribute(
						"transform",
						"translate(" + barRect.x + "," + barRect.y + ")",
					);
					bg.setAttribute("data-open", open ? "true" : "false");
					bg.style.display = "";
					var lbl = bg.querySelector(".bar-label");
					if (open) {
						lbl.textContent = "▾ " + BAR_LABELS[cid][0];
					} else {
						lbl.textContent = "▸ Show " + BAR_LABELS[cid][0];
					}
					cursor = barRect.y + 28;

					if (open) {
						cursor += 10;
						var startY = cursor;
						if (cid === "model" || cid === "tool") {
							var dimW = 163,
								strideX = 173;
							var h = cid === "model" ? 40 : 34,
								strideY = cid === "model" ? 46 : 40;
							if (cid === "model") {
								var gridIds = CHILDREN_OF[cid].filter(function (nid) {
									return nodeById[nid].type !== "mcp";
								});
								var mcpIds = CHILDREN_OF[cid].filter(function (nid) {
									return nodeById[nid].type === "mcp";
								});
								gridIds.forEach(function (nid, i) {
									var colIdx = i % 2,
										rowIdx = Math.floor(i / 2);
									var px = box.x + colIdx * strideX,
										py = startY + rowIdx * strideY;
									POS[nid] = { x: px, y: py, w: dimW, h: h };
									placeGroup(nid, px, py, true);
								});
								var rows = Math.ceil(gridIds.length / 2);
								cursor = gridIds.length
									? startY + (rows - 1) * strideY + h
									: startY;
								mcpIds.forEach(function (nid) {
									var nn2 = nodeById[nid],
										md = CARD_DIM[nn2.type];
									cursor += 9;
									POS[nid] = { x: box.x, y: cursor, w: md.w, h: md.h };
									placeGroup(nid, box.x, cursor, true);
									cursor += md.h;
								});
							} else {
								// Tool: pack consecutive non-mcp runs in the 2-col grid; each mcp node closes the run, sits full-width, and starts a fresh run.
								var runStart = startY,
									runIdx = 0,
									curY = startY,
									bottomY = startY;
								CHILDREN_OF[cid].forEach(function (nid) {
									var nn3 = nodeById[nid];
									if (nn3.type === "mcp") {
										if (runIdx > 0)
											curY =
												runStart +
												(Math.ceil(runIdx / 2) - 1) * strideY +
												h +
												9;
										var md3 = CARD_DIM[nn3.type];
										POS[nid] = { x: box.x, y: curY, w: md3.w, h: md3.h };
										placeGroup(nid, box.x, curY, true);
										bottomY = curY + md3.h;
										curY = bottomY + 9;
										runStart = curY;
										runIdx = 0;
									} else {
										var tpx = box.x + (runIdx % 2) * strideX,
											tpy = runStart + Math.floor(runIdx / 2) * strideY;
										POS[nid] = { x: tpx, y: tpy, w: dimW, h: h };
										placeGroup(nid, tpx, tpy, true);
										bottomY = tpy + h;
										runIdx++;
									}
								});
								cursor = bottomY;
							}
						} else {
							CHILDREN_OF[cid].forEach(function (nid, i) {
								var nn = nodeById[nid],
									d = CARD_DIM[nn.type];
								var py = cursor;
								POS[nid] = { x: box.x, y: py, w: d.w, h: d.h };
								placeGroup(nid, box.x, py, true);
								cursor = py + d.h + 9;
							});
							cursor -= 9;
						}
						maxBottom = Math.max(maxBottom, cursor);
					}
					maxBottom = Math.max(maxBottom, BAR_POS[cid].y + 28);
					cursor += 26;
				} else {
					cursor += 22;
				}
				maxBottom = Math.max(maxBottom, box.y + box.h);
			});
			colBottoms[col] = cursor;
		}

		var totalH = Math.max(860, Math.ceil((maxBottom + 24) / 20) * 20);
		svg.setAttribute("viewBox", "0 0 " + MAP_W + " " + totalH);
	}

	function rectOf(id) {
		if (POS[id]) return POS[id];
		if (CONCEPT_POS[id]) return CONCEPT_POS[id];
		return null;
	}
	function endpointRect(id) {
		if (POS[id]) return POS[id];
		var oc = ownerConceptOf[id];
		if (oc && BAR_POS[oc]) return BAR_POS[oc];
		if (oc && CONCEPT_POS[oc]) return CONCEPT_POS[oc];
		return null;
	}
	function ports(a, b) {
		var acx = a.x + a.w / 2,
			acy = a.y + a.h / 2,
			bcx = b.x + b.w / 2,
			bcy = b.y + b.h / 2;
		if (a.x + a.w <= b.x + 4)
			return { x1: a.x + a.w, y1: acy, x2: b.x, y2: bcy, horiz: true };
		if (b.x + b.w <= a.x + 4)
			return { x1: a.x, y1: acy, x2: b.x + b.w, y2: bcy, horiz: true };
		if (bcy >= acy)
			return { x1: acx, y1: a.y + a.h, x2: bcx, y2: b.y, horiz: false };
		return { x1: acx, y1: a.y, x2: bcx, y2: b.y + b.h, horiz: false };
	}
	function curveD(p) {
		var dist = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
		var off = Math.max(30, Math.min(120, dist * 0.35));
		if (p.horiz)
			return (
				"M" +
				p.x1 +
				" " +
				p.y1 +
				" C " +
				(p.x1 + (p.x2 >= p.x1 ? off : -off)) +
				" " +
				p.y1 +
				", " +
				(p.x2 + (p.x2 >= p.x1 ? -off : off)) +
				" " +
				p.y2 +
				", " +
				p.x2 +
				" " +
				p.y2
			);
		return (
			"M" +
			p.x1 +
			" " +
			p.y1 +
			" C " +
			p.x1 +
			" " +
			(p.y1 + (p.y2 >= p.y1 ? off : -off)) +
			", " +
			p.x2 +
			" " +
			(p.y2 + (p.y2 >= p.y1 ? -off : off)) +
			", " +
			p.x2 +
			" " +
			p.y2
		);
	}
	function bezierAt(p, c1, c2, t) {
		var u = 1 - t;
		return {
			x:
				u * u * u * p.x1 +
				3 * u * u * t * c1.x +
				3 * u * t * t * c2.x +
				t * t * t * p.x2,
			y:
				u * u * u * p.y1 +
				3 * u * u * t * c1.y +
				3 * u * t * t * c2.y +
				t * t * t * p.y2,
		};
	}
	function pathPoints(p) {
		var dist = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
		var off = Math.max(30, Math.min(120, dist * 0.35));
		var c1 = p.horiz
			? { x: p.x1 + (p.x2 >= p.x1 ? off : -off), y: p.y1 }
			: { x: p.x1, y: p.y1 + (p.y2 >= p.y1 ? off : -off) };
		var c2 = p.horiz
			? { x: p.x2 + (p.x2 >= p.x1 ? -off : off), y: p.y2 }
			: { x: p.x2, y: p.y2 + (p.y2 >= p.y1 ? -off : off) };
		return { c1: c1, c2: c2 };
	}
	function drawEdge(parent, aRect, bRect, opts) {
		var d = curveD(ports(aRect, bRect));
		var attrs = {
			d: d,
			class: opts.cls,
			"data-kind": opts.kind || "",
			"marker-end": "url(#" + (opts.marker || "arr") + ")",
		};
		if (opts.source) attrs["data-source"] = opts.source;
		if (opts.target) attrs["data-target"] = opts.target;
		if (opts.sim) attrs["data-sim"] = "true";
		var path = el("path", attrs);
		parent.appendChild(path);
		if (opts.label) path.appendChild(el("title", {}, opts.label));
		return path;
	}

	var PLACED_LABELS = [];
	function labelBoxHits(x, y, label) {
		var w = label.length * 6.4 + 10,
			h = 16;
		var lr = { x: x - w / 2, y: y - 12, w: w, h: h };
		var hit = function (r) {
			return (
				lr.x < r.x + r.w + 4 &&
				lr.x + lr.w > r.x - 4 &&
				lr.y < r.y + r.h + 3 &&
				lr.y + lr.h > r.y - 3
			);
		};
		for (var p = 0; p < PLACED_LABELS.length; p++)
			if (hit(PLACED_LABELS[p])) return true;
		for (var k in CONCEPT_POS) if (hit(CONCEPT_POS[k])) return true;
		for (var j in POS) if (hit(POS[j])) return true;
		for (var b in BAR_POS) if (hit(BAR_POS[b])) return true;
		return false;
	}
	function bestLabelSpot(candidates, label) {
		for (var i = 0; i < candidates.length; i++) {
			if (!labelBoxHits(candidates[i].x, candidates[i].y, label))
				return candidates[i];
		}
		return candidates[0];
	}

	function renderStaticEdges() {
		while (staticG.firstChild) staticG.removeChild(staticG.firstChild);
		while (staticLabelsG.firstChild)
			staticLabelsG.removeChild(staticLabelsG.firstChild);
		PLACED_LABELS = [];
		if (state.selType !== "concept" || !state.selId) return;
		STATIC_SPECS.filter(function (spec) {
			return spec.from === state.selId || spec.to === state.selId;
		}).forEach(function (spec) {
			var a = CONCEPT_POS[spec.from],
				b = CONCEPT_POS[spec.to];
			if (!a || !b) return;
			var d, labelPt;
			if (spec.topArc) {
				var x1 = a.x + a.w,
					y1 = a.y + a.h / 2,
					x2 = b.x,
					y2 = b.y + b.h / 2;
				var peakY = Math.min(a.y, b.y) - 40;
				d =
					"M" +
					x1 +
					" " +
					y1 +
					" C " +
					(x1 + 130) +
					" " +
					peakY +
					", " +
					(x2 - 130) +
					" " +
					peakY +
					", " +
					x2 +
					" " +
					y2;
				labelPt = bestLabelSpot(
					[{ x: (x1 + x2) / 2, y: peakY + 6 }],
					spec.label,
				);
			} else {
				var p = ports(a, b),
					cc = pathPoints(p);
				d = curveD(p);
				var cands = [];
				if (Math.abs(a.y - b.y) < 10) {
					var gx = a.x < b.x ? (a.x + a.w + b.x) / 2 : (b.x + b.w + a.x) / 2;
					cands.push({ x: gx, y: Math.min(a.y, b.y) - 10 });
				}
				var ts = [0.5, 0.38, 0.62, 0.28, 0.72, 0.2, 0.8, 0.14, 0.86];
				ts.forEach(function (t) {
					var q = bezierAt(p, cc.c1, cc.c2, t);
					[-10, -22, -38, 12, 26, -56, 42, -76, 62].forEach(function (dy) {
						[-48, 0, 48].forEach(function (dx) {
							cands.push({ x: q.x + dx, y: q.y + dy });
						});
					});
				});
				labelPt = bestLabelSpot(cands, spec.label);
			}
			var pathEl = el("path", {
				class: "edge",
				"data-from": spec.from,
				"data-to": spec.to,
				d: d,
				"marker-end": "url(#arr)",
			});
			if (spec.both) pathEl.setAttribute("marker-start", "url(#arr)");
			pathEl.appendChild(el("title", {}, spec.label));
			staticG.appendChild(pathEl);
			var lw = spec.label.length * 6.4 + 10;
			PLACED_LABELS.push({
				x: labelPt.x - lw / 2,
				y: labelPt.y - 12,
				w: lw,
				h: 16,
			});
			var lb = el(
				"text",
				{
					class: "edge-label",
					"data-from": spec.from,
					"data-to": spec.to,
					"font-size": 11.5,
					x: Math.round(labelPt.x),
					y: Math.round(labelPt.y),
					"text-anchor": "middle",
				},
				spec.label,
			);
			staticLabelsG.appendChild(lb);
		});
	}

	function focusEdgePasses(e, sel) {
		if (e.explicit) {
			var other = e.source === sel ? e.target : e.source;
			if (
				other &&
				nodeById[other] &&
				nodeById[other].type === "package" &&
				e.kind !== "uses-model"
			)
				return false;
			return true;
		}
		if (e.kind === "inherits-skill-discovery" && e.source === sel) {
			if (isSimulating(sel)) return false;
			return true;
		}
		return false;
	}

	function renderInstanceEdges() {
		while (instEdges.firstChild) instEdges.removeChild(instEdges.firstChild);
		var drawn = {};
		var draw = function (e, via) {
			var key = e.source + "|" + e.target + "|" + e.kind;
			if (drawn[key]) return;
			var cls = "inst-edge kind-" + e.kind + " focused" + (via ? " hop2" : "");
			if (e.target === state.selId) cls += " incoming";
			var a = endpointRect(e.source),
				b = endpointRect(e.target);
			if (!a || !b) return;
			drawn[key] = drawEdge(instEdges, a, b, {
				cls: cls,
				kind: e.kind,
				source: e.source,
				target: e.target,
				marker: via
					? "arr"
					: e.kind === "inherits-skill-discovery"
						? "arr"
						: "arr-hi",
				label:
					(via ? "2-hop via " + via + " \u00b7 " : "") +
					e.kind +
					" \u00b7 " +
					(e.label || "") +
					" \u00b7 modes: " +
					(e.modes || []).join(","),
			});
		};
		if (state.selType === "instance" && state.selId) {
			var sel = state.selId;
			var inc = incidentEdges(sel).filter(function (e) {
				return focusEdgePasses(e, sel);
			});
			// Dashed discovery bundle first so solid links sit on top.
			inc
				.filter(function (e) {
					return e.kind === "inherits-skill-discovery";
				})
				.forEach(function (e) {
					draw(e);
				});
			inc
				.filter(function (e) {
					return e.kind !== "inherits-skill-discovery";
				})
				.forEach(function (e) {
					draw(e);
				});
			hop2Edges(sel).forEach(function (h) {
				draw(h.edge, h.via);
			});
		}
		if (state.selType === "instance" && isSimulating(state.selId)) {
			var simSrc = state.selId;
			simSkillIds(simSrc).forEach(function (tid) {
				var a = POS[simSrc],
					b = POS[tid];
				if (a && b)
					drawEdge(instEdges, a, b, {
						cls: "inst-edge sim-edge",
						kind: "simulated-skill",
						sim: true,
						source: simSrc,
						target: tid,
						marker: "arr-sim",
						label: "Simulated: skills -> " + nodeById[tid].label,
					});
			});
		}
	}

	// Dimming and the inspector's Related list derive from the same specs that
	// draw the arrows, so a concept with an arrow to it is never dimmed.
	function relatedConceptIds(id) {
		var out = [];
		STATIC_SPECS.forEach(function (s) {
			if (s.from === id) out.push(s.to);
			if (s.to === id) out.push(s.from);
		});
		return out;
	}
	function renderDynamicEdges() {
		// Concept focus draws only STATIC_SPECS via renderStaticEdges; no dynamic layer.
		while (edgesDynamic.firstChild)
			edgesDynamic.removeChild(edgesDynamic.firstChild);
	}

	function updateClasses() {
		var selConceptLinks =
			state.selType === "concept" ? relatedConceptIds(state.selId) : null;
		document.querySelectorAll("#concept-nodes .node").forEach(function (g) {
			var id = g.getAttribute("data-id");
			g.classList.toggle(
				"dimmed",
				!!selConceptLinks &&
					id !== state.selId &&
					selConceptLinks.indexOf(id) < 0,
			);
			g.classList.toggle(
				"selected",
				state.selType === "concept" && id === state.selId,
			);
		});
		document.querySelectorAll("#edges-static .edge").forEach(function (p) {
			var inc =
				selConceptLinks &&
				(p.getAttribute("data-from") === state.selId ||
					p.getAttribute("data-to") === state.selId);
			p.classList.toggle("dimmed", !!selConceptLinks && !inc);
			p.classList.toggle("hl", !!inc);
		});
		document
			.querySelectorAll("#edges-static-labels .edge-label")
			.forEach(function (lb) {
				var inc =
					selConceptLinks &&
					(lb.getAttribute("data-from") === state.selId ||
						lb.getAttribute("data-to") === state.selId);
				lb.classList.toggle("dimmed", !!selConceptLinks && !inc);
			});

		var related = null;
		if (state.selType === "instance" && state.selId) {
			related = {};
			incidentEdges(state.selId).forEach(function (e) {
				related[e.source] = true;
				related[e.target] = true;
			});
			hop2Edges(state.selId).forEach(function (h) {
				related[h.via] = true;
				related[h.far] = true;
			});
			related[state.selId] = true;
			if (isSimulating(state.selId)) {
				var simIds = simSkillIds(state.selId);
				WS_SKILL_IDS.forEach(function (id) {
					if (simIds.indexOf(id) < 0) delete related[id];
				});
				simIds.forEach(function (id) {
					related[id] = true;
				});
			}
		}
		document
			.querySelectorAll("#instance-nodes .inst-node")
			.forEach(function (g) {
				var id = g.getAttribute("data-id");
				g.classList.toggle(
					"selected",
					state.selType === "instance" && id === state.selId,
				);
				g.classList.toggle(
					"related",
					!!related && !!related[id] && id !== state.selId,
				);
				g.classList.toggle("dimmed-inst", !!related && !related[id]);
				g.classList.toggle(
					"sim-target",
					isSimulating(state.selId) &&
						simSkillIds(state.selId).indexOf(id) >= 0,
				);
			});
	}

	function refresh() {
		computeLayout();
		renderStaticEdges();
		renderInstanceEdges();
		renderDynamicEdges();
		updateClasses();
	}

	// ---------- prompt templates (browser-only generation from embedded graph) ----------
	function thinkingNote(d) {
		return d.thinking
			? "`" + d.thinking + "`"
			: "unset (no thinking: line; do not add one)";
	}
	function currentSkillsState(d) {
		if (!d.skillsPresent)
			return (
				"skills is currently omitted, so this definition inherits workspace skill discovery (all " +
				WS_SKILLS.length +
				" workspace skills in pi/skills/)"
			);
		if (!d.skills || d.skills.length === 0)
			return "skills is currently explicitly set to [] (no workspace skills; discovery is off)";
		return "skills is currently explicitly set to: " + d.skills.join(", ");
	}
	function privateNote(d) {
		var priv = d.privateSkills || [];
		if (priv.length)
			return (
				"Private skills for this definition (" +
				priv
					.map(function (s) {
						return "`" + s + "`";
					})
					.join(", ") +
				") are passed via --skill and always load regardless of the skills: setting; they are not part of the workspace skills list you write."
			);
		return "This definition has no private skills; private skills, when present, always load via --skill regardless of the skills: setting.";
	}
	function scopeSkillsPrompt(node, targets) {
		var d = node.detail,
			defName = node.name,
			filePath = d.absPath || node.filePath || "";
		var yaml = targets.length
			? "skills:\n" +
				targets
					.map(function (s) {
						return "  - " + s;
					})
					.join("\n")
			: "skills: []";
		return [
			"I'd like to narrow down which workspace skills " +
				defName +
				" loads. Please edit the frontmatter of " +
				filePath +
				" for me.",
			"Right now " +
				currentSkillsState(d) +
				". Its current model is `" +
				d.model +
				"` and thinking is " +
				thinkingNote(d) +
				(d.privateSkills && d.privateSkills.length
					? "; " + privateNote(d)
					: ""),
			"Here is the thing to get right: writing any `skills:` list (even `skills: []`) turns on --no-skills and disables workspace skill discovery, so only the listed workspace skills plus private skills load. Leaving `skills` omitted instead keeps discovery on and loads every workspace skill. Private skills always load via --skill regardless of this setting, so " +
				(d.privateSkills && d.privateSkills.length
					? d.privateSkills
							.map(function (s) {
								return "`" + s + "`";
							})
							.join(", ") + " will still load"
					: "any private skills will still load") +
				".",
			targets.length
				? "Please write exactly this skills list in the frontmatter (under the top-level keys, before subagent:):\n\n" +
					yaml +
					"\n\nThat should leave " +
					defName +
					" loading only " +
					targets
						.map(function (s) {
							return "`" + s + "`";
						})
						.join(", ") +
					" from workspace skills, plus its private skills."
				: "Please write exactly `skills: []` in the frontmatter. That should leave " +
					defName +
					" loading no workspace skills at all, plus any private skills.",
			"Scope to keep in mind when you edit: model, thinking, and skills affect both talk_to_agent launches and peer `bench agent " +
				defName +
				"` launches; subagent.* (max_turns, tools, mcp) affects only talk_to_agent launches, so leave those alone here.",
			"Please preserve everything else exactly as it is: model (`" +
				d.model +
				"`), thinking (" +
				thinkingNote(d) +
				"), " +
				(d.maxTurns ? "subagent.max_turns: " + d.maxTurns + ", " : "") +
				"subagent.tools (" +
				((d.declaredTools || []).join(", ") || "unset") +
				"), and subagent.mcp (" +
				((d.mcp || []).join(", ") || "[]") +
				"). Edit ONLY the frontmatter in that one file (" +
				filePath +
				"): do not touch the body below the closing ---, and do not touch any other file.",
			"When you are done, briefly report what you changed (the new skills list) and confirm the preserved fields above were left unchanged.",
		].join("\n\n");
	}
	function changeModelPrompt(node, targetModel) {
		var d = node.detail,
			defName = node.name,
			filePath = d.absPath || node.filePath || "";
		return [
			"Could you switch " +
				defName +
				" to a different model? Please edit the frontmatter of " +
				filePath +
				".",
			"It currently uses `" +
				d.model +
				"`; I'd like it to use `" +
				targetModel +
				"` (full provider-qualified id). The top-level `model:` field applies to both launch modes (talk_to_agent and peer `bench agent " +
				defName +
				"`), so this one change covers both.",
			"Please change only the model line to:\n\nmodel: " +
				targetModel +
				"\n\nPreserve everything else exactly: thinking (" +
				thinkingNote(d) +
				"), skills (" +
				(d.skillsPresent
					? d.skills.length
						? d.skills.join(", ")
						: "[]"
					: "omitted, inheriting workspace discovery") +
				"), subagent.max_turns (" +
				(d.maxTurns || "unset") +
				"), subagent.tools (" +
				((d.declaredTools || []).join(", ") || "unset") +
				"), subagent.mcp (" +
				((d.mcp || []).join(", ") || "[]") +
				"), and the body below the closing ---. Edit ONLY the frontmatter in that one file and do not touch any other file.",
			"Briefly report the old and new model when you are done.",
		].join("\n\n");
	}
	function restrictMcpPrompt(node, targets) {
		var d = node.detail,
			defName = node.name,
			filePath = d.absPath || node.filePath || "";
		var yaml = targets.length
			? "subagent:\n  mcp:\n" +
				targets
					.map(function (s) {
						return "    - " + s;
					})
					.join("\n")
			: "subagent:\n  mcp: []";
		var normWild = targets.map(function (s) {
			return "mcp__" + s.replace(/-/g, "_") + "__*";
		});
		var privTools = d.privateTools || [];
		return [
			"I'd like to adjust which MCP servers " +
				defName +
				" can use in subagent launches. Please edit the frontmatter of " +
				filePath +
				".",
			"It currently declares subagent.mcp as " +
				(d.mcpPresent ? (d.mcp.length ? d.mcp.join(", ") : "[]") : "unset") +
				" and subagent.tools as " +
				((d.declaredTools || []).join(", ") || "unset") +
				(privTools.length
					? "; it also has private tool" +
						(privTools.length > 1 ? "s" : "") +
						" (" +
						privTools.join(", ") +
						") which still load via -e (private tool files) regardless of this change"
					: "") +
				". Its model is `" +
				d.model +
				"` and thinking is " +
				thinkingNote(d) +
				".",
			"Please write exactly this under subagent: in the frontmatter:\n\n" +
				yaml +
				"\n\n" +
				(targets.length
					? "With a non-empty list, MCP is scoped to " +
						targets.join(", ") +
						" for talk_to_agent launches, and when subagent.tools is non-empty the launcher auto-adds " +
						normWild
							.map(function (s) {
								return "`" + s + "`";
							})
							.join(", ") +
						" wildcard(s) to the compiled tool allowlist unless an exact mcp__" +
						targets
							.map(function (s) {
								return s.replace(/-/g, "_");
							})
							.join(", mcp__") +
						"__... entry is already present in subagent.tools."
					: "Writing mcp: [] disables MCP for talk_to_agent launches (--no-mcp in subagent mode); there will be no mcp__ tools in the compiled allowlist."),
			"Two rules worth noting: subagent.mcp (and subagent.tools) apply ONLY to talk_to_agent launches; peer root launches (`bench agent " +
				defName +
				'`) ignore them entirely (root argv omits --tools and --no-mcp). And a non-empty mcp together with subagent.tools: [] fails launch compile ("no tools can load them"), so do NOT set subagent.tools: [] as part of this change.',
			"Preserve everything else exactly: model (`" +
				d.model +
				"`), thinking (" +
				thinkingNote(d) +
				"), skills (" +
				(d.skillsPresent
					? d.skills.length
						? d.skills.join(", ")
						: "[]"
					: "omitted, inheriting workspace discovery") +
				"), subagent.max_turns (" +
				(d.maxTurns || "unset") +
				"), subagent.tools (" +
				((d.declaredTools || []).join(", ") || "unset") +
				") unchanged (note the wildcard behaviour above in your reply instead of editing tools), and the body below the closing ---. Edit ONLY the frontmatter in that one file (" +
				filePath +
				") and do not touch any other file.",
			"Briefly report the new subagent.mcp list, whether a wildcard was/is expected to be auto-added, and confirm the preserved fields were left unchanged.",
		].join("\n\n");
	}
	function generatePrompt(node) {
		var ps = promptStateFor(node);
		if (ps.action === "model") return changeModelPrompt(node, ps.model);
		if (ps.action === "mcp") return restrictMcpPrompt(node, ps.mcp);
		return scopeSkillsPrompt(node, ps.skills);
	}

	// ---------- inspector ----------
	function chipsFor(ids) {
		return ids
			.map(function (id) {
				var n = nodeById[id];
				var label = n ? (n.type === "definition" ? n.name : n.label) : id;
				return (
					'<button type="button" class="rel-chip" data-inst="' +
					esc(id) +
					'">' +
					esc(label) +
					"</button>"
				);
			})
			.join("");
	}
	function kv(rows) {
		return (
			'<dl class="kv">' +
			rows
				.map(function (r) {
					return (
						"<dt>" +
						esc(r[0]) +
						"</dt><dd>" +
						esc(r[1] == null ? "" : r[1]) +
						"</dd>"
					);
				})
				.join("") +
			"</dl>"
		);
	}
	function simBanner() {
		if (!isSimulating(state.selId)) return "";
		return (
			'<div class="sim-banner" id="sim-banner"><span>Simulation preview · no files changed</span>' +
			'<button type="button" class="btn" id="reset-sim">Reset simulation</button></div>'
		);
	}
	function launchFieldsByMode(d, defId) {
		var mcpVal =
			d.mcp && d.mcp.length
				? d.mcp.join(", ")
				: "[] (--no-mcp in subagent; ignored in peer root)";
		var skillVal = isSimulating(defId)
			? "SIMULATION PREVIEW: skills: [" +
				promptStateFor(nodeById[defId]).skills.join(", ") +
				"] (--no-skills on, discovery off)"
			: d.skillsPresent
				? "Explicit skills: " +
					((d.skills || []).join(", ") || "[] (none)") +
					" — workspace discovery off (--no-skills)."
				: "Inherits all 7 workspace skills via pi/skills discovery (skills field omitted; --no-skills absent).";
		var rows = [
			["model", '<span class="mtag both">both modes</span>', d.model || ""],
			[
				"thinking",
				'<span class="mtag both">both modes</span>',
				d.thinking || "(default)",
			],
			["skills", '<span class="mtag both">both modes</span>', skillVal],
			[
				"subagent.tools",
				'<span class="mtag sub">subagent only</span>',
				(d.declaredTools || []).join(", ") || "unset",
			],
			["subagent.mcp", '<span class="mtag sub">subagent only</span>', mcpVal],
			[
				"subagent.max_turns",
				'<span class="mtag sub">subagent only</span>',
				(d.maxTurns || "") +
					" (enforced only in talk_to_agent; validated in both modes)",
			],
			[
				"private tools",
				'<span class="mtag both">both modes</span>',
				(d.privateTools || []).join(", ") || "none",
			],
			[
				"private skills",
				'<span class="mtag both">both modes</span>',
				(d.privateSkills || []).join(", ") || "none",
			],
		];
		return rows
			.map(function (r) {
				return (
					'<div class="field-row"><div class="field-name">' +
					esc(r[0]) +
					r[1] +
					'</div><div class="field-val">' +
					esc(r[2]) +
					"</div></div>"
				);
			})
			.join("");
	}
	function promptControlsHtml(node) {
		var d = node.detail,
			ps = promptStateFor(node);
		var opt = function (v, label) {
			return (
				'<option value="' +
				esc(v) +
				'"' +
				(ps.action === v ? " selected" : "") +
				">" +
				esc(label) +
				"</option>"
			);
		};
		var html =
			'<div class="prompt-controls"><label>Action <select id="prompt-action">' +
			opt("skills", "Scope skills") +
			opt("model", "Change model") +
			opt("mcp", "Restrict MCP") +
			"</select></label></div>";
		if (ps.action === "model") {
			var models = MODEL_IDS.slice();
			if (models.indexOf(d.model) < 0) models.push(d.model);
			html +=
				'<div class="prompt-checks"><label>Model <select id="prompt-model">' +
				models
					.map(function (m) {
						return (
							'<option value="' +
							esc(m) +
							'"' +
							(ps.model === m ? " selected" : "") +
							">" +
							esc(m) +
							"</option>"
						);
					})
					.join("") +
				"</select></label></div>";
		} else if (ps.action === "mcp") {
			html +=
				'<div class="prompt-checks" id="prompt-targets">' +
				MCP_SERVERS.map(function (s) {
					return (
						'<label><input type="checkbox" class="prompt-mcp" value="' +
						esc(s) +
						'"' +
						(ps.mcp.indexOf(s) >= 0 ? " checked" : "") +
						"> " +
						esc(s) +
						"</label>"
					);
				}).join("") +
				'</div><p class="note">Uncheck all to write mcp: [] (disables MCP in subagent launches; peer root launches ignore subagent.mcp either way).</p>';
		} else {
			html +=
				'<div class="prompt-checks" id="prompt-targets">' +
				WS_SKILLS.map(function (s) {
					return (
						'<label><input type="checkbox" class="prompt-skill" value="' +
						esc(s.name) +
						'"' +
						(ps.skills.indexOf(s.name) >= 0 ? " checked" : "") +
						"> " +
						esc(s.name) +
						"</label>"
					);
				}).join("") +
				'</div><p class="note">Checked skills are simulated on the canvas (green links) when they differ from the current setting. Private skills always load via --skill and are not part of this list.</p>';
		}
		return html;
	}
	function definitionInspector(n) {
		var d = n.detail;
		var html =
			simBanner() +
			'<div class="detail-head"><span class="tag s">definition</span><h2>' +
			esc(n.name) +
			"</h2></div>" +
			'<p class="detail-inst">' +
			esc(n.filePath || "") +
			"</p>" +
			'<p class="detail-desc">' +
			esc(d.description || "") +
			"</p>" +
			"<h3>Launch fields by mode</h3>" +
			launchFieldsByMode(d, n.id) +
			"<h3>Compiled subagent tool allowlist</h3><div class='mono'>" +
			esc(d.compiledToolsCsv || "") +
			"</div>";

		html +=
			'<details class="prompt-box" open><summary>Generated prompt (copy-paste handoff)</summary>' +
			promptControlsHtml(n) +
			'<textarea class="prompt" id="prompt-preview" readonly>' +
			esc(generatePrompt(n)) +
			"</textarea>" +
			'<div style="margin-top:8px"><button type="button" class="btn" id="copy-prompt">Copy prompt</button><span class="copy-status" id="copy-status"></span></div></details>';
		return html;
	}
	function genericInspector(n) {
		var d = n.detail || {},
			s = n.summary || {};
		var rows = Object.keys(s).map(function (k) {
			return [k, Array.isArray(s[k]) ? s[k].join(", ") : s[k]];
		});
		var html =
			simBanner() +
			'<div class="detail-head"><span class="tag s">' +
			esc(n.type) +
			"</span><h2>" +
			esc(n.label) +
			"</h2></div>" +
			(n.filePath ? '<p class="detail-inst">' + esc(n.filePath) + "</p>" : "") +
			(n.subtitle ? '<p class="detail-desc">' + esc(n.subtitle) + "</p>" : "") +
			(n.type === "mcp" ? "" : kv(rows));
		var chips = [],
			lines = [];
		if (n.type === "model") {
			var usedBy = (d.referencedByDefinitions || []).map(function (x) {
				return x.indexOf(":") >= 0 ? x : "definition:" + x;
			});
			lines.push(
				"<p>Used by " +
					usedBy.length +
					" definition" +
					(usedBy.length === 1 ? "" : "s") +
					(d.isRootDefault ? " · ★ root default" : "") +
					"</p>",
			);
			chips = chips.concat(usedBy);
		} else if (n.type === "skill") {
			if (d.description)
				lines.push('<p class="detail-desc">' + esc(d.description) + "</p>");
			var inh = (d.inheritedByDefinitions || []).map(function (x) {
				return x.indexOf(":") >= 0 ? x : "definition:" + x;
			});
			if (inh.length) lines.push("<p>Inherited by:</p>");
			chips = chips.concat(inh);
			if (d.ownerDefinition) chips.push("definition:" + d.ownerDefinition);
		} else if (n.type === "tool") {
			if (n.origin === "mcp")
				lines.push(
					"<p>Exposed by MCP server <code>parallel-mcp-custom</code> as <code>" +
						esc(d.piToolName || n.name) +
						"</code> (via <code>pi/mcp.json</code>).</p>",
				);
			var decl = (d.declaredByDefinitions || []).map(function (x) {
				return x.indexOf(":") >= 0 ? x : "definition:" + x;
			});
			lines.push(
				decl.length
					? "<p>Declared in <code>subagent.tools</code> (subagent launches only) by:</p>"
					: "<p>Private tool loaded via <code>-e</code> file path.</p>",
			);
			chips = chips.concat(decl);
		} else if (n.type === "mcp") {
			chips = (d.declaredByDefinitions || []).map(function (x) {
				return "definition:" + x;
			});
			var toolLines = MCP_EXPOSED.map(function (t) {
				return "<code>" + esc(t.piTool) + "</code>";
			}).join("<br>");
			lines.push("<h3>Exposed tools (3)</h3>" + toolLines);
			lines.push(
				"<p>Wildcard allowlist pattern: <code>" +
					esc(d.toolPattern || "mcp__parallel_mcp_custom__*") +
					"</code>. Exposed via <code>pi/mcp.json</code> URL <code>tools=</code> param (web_search, web_fetch, web_decisions).</p>",
			);
			lines.push(
				"<p>Declared by <code>researcher</code> via <code>subagent.mcp</code> " +
					'<span class="mtag sub">subagent only</span>' +
					" (ignored by peer root). The other 5 definitions pass <code>--no-mcp</code> in subagent mode.</p>",
			);
		} else if (n.type === "command") {
			lines.push(
				"<p>Registered by the <code>" +
					esc(d.providedBy || "") +
					"</code> extension; run by a human in a root session. Dashed pink links show tools it activates on run.</p>",
			);
		} else if (n.type === "root") {
			chips = [];
			lines.push("<p>Provenance: <code>pi/settings.json</code></p>");
			lines.push(
				kv([
					[
						"default model",
						(d.defaultModelRaw || "muse-ember-1.1") +
							" (resolved " +
							(d.defaultModelResolved || "opencode-go/muse-ember-1.1") +
							")",
					],
					["thinking", d.defaultThinkingLevel || "medium"],
					[
						"defaultTools",
						((d.defaultToolsResolved || []).join(", ") || "(none)") +
							" (settings " +
							JSON.stringify(d.defaultToolsRaw || []) +
							")",
					],
					["packages", (d.packageSpecs || []).map(shortPkg).join(", ")],
					["skill discovery", "7 workspace skills (default, via pi/skills)"],
				]),
			);
			lines.push(
				'<p class="note">Prompt-scoping prompts apply to AGENT.md definitions, not to the root agent, so there is no generated skills prompt here.</p>',
			);
		}
		var incident = incidentEdges(n.id).filter(function (e) {
			return e.explicit;
		});
		incident.forEach(function (e) {
			var o = e.source === n.id ? e.target : e.source;
			if (chips.indexOf(o) < 0) chips.push(o);
		});
		hop2Edges(n.id).forEach(function (h) {
			if (chips.indexOf(h.far) < 0) chips.push(h.far);
		});
		html +=
			lines.join("") +
			(chips.length
				? '<h3>Related</h3><div class="rel-list">' + chipsFor(chips) + "</div>"
				: "");
		return html;
	}
	function conceptInspector(c) {
		var rel = [];
		STATIC_SPECS.forEach(function (s) {
			if (s.from === c.id) rel.push({ id: s.to, verb: s.label, dir: "→" });
			if (s.to === c.id) rel.push({ id: s.from, verb: s.label, dir: "←" });
		});
		var childIds = CHILDREN_OF[c.id] || [];
		var open = !!state.expandedConcepts[c.id];
		return (
			simBanner() +
			'<div class="detail-head"><span class="tag s">structural concept</span><h2>' +
			esc(c.title) +
			"</h2></div>" +
			'<p class="today-line">' +
			esc(c.today) +
			"</p>" +
			'<p class="detail-desc">' +
			esc(c.desc) +
			"</p>" +
			(childIds.length
				? "<h3>Stacked instances</h3><p>" +
					(open
						? "Expanded on canvas below this concept."
						: "Collapsed under this concept (" + childIds.length + " cards).") +
					"</p>" +
					'<p><button type="button" class="btn" id="toggle-concept-stack" data-cid="' +
					esc(c.id) +
					'">' +
					(open ? "Collapse stack" : "Expand stack (" + childIds.length + ")") +
					"</button></p>" +
					(open ? '<div class="rel-list">' + chipsFor(childIds) + "</div>" : "")
				: "") +
			'<h3>Related concepts</h3><div class="rel-list">' +
			rel
				.map(function (r) {
					var t = conceptById[r.id];
					return (
						'<button type="button" class="rel-chip" data-concept="' +
						esc(r.id) +
						'"><span class="verb">' +
						esc(r.verb) +
						'</span><span class="dir">' +
						r.dir +
						"</span>" +
						esc(t ? t.title : r.id) +
						"</button>"
					);
				})
				.join("") +
			'</div><p style="margin-top:14px"><button type="button" class="btn" id="trace-reset">Clear trace</button></p>'
		);
	}
	function renderInspector() {
		if (state.selType === "concept" && conceptById[state.selId]) {
			inspector.innerHTML = conceptInspector(conceptById[state.selId]);
			return;
		}
		if (state.selType === "instance" && nodeById[state.selId]) {
			var n = nodeById[state.selId];
			inspector.innerHTML =
				n.type === "definition" ? definitionInspector(n) : genericInspector(n);
			return;
		}
		inspector.innerHTML =
			simBanner() +
			"<h2>Inspector</h2>" +
			"<p>Click any card to draw links to its dependency cards (models, skills, tools, MCP servers, packages). Stack bars open a concept's full card stack.</p>" +
			kv([
				["definitions", "6 AGENT.md + 1 root agent"],
				["skills", "7 workspace + 1 private"],
				["models", "12 scoped · 6 in use"],
				["tools", "12 tools (3 via MCP) + 1 MCP server"],
				[
					"local extensions",
					graph.nodes.filter(function (n) {
						return n.type === "extension";
					}).length,
				],
				[
					"packages",
					graph.nodes.filter(function (n) {
						return n.type === "package";
					}).length,
				],
				["mcp servers", 1],
			]) +
			'<p class="note">All 6 structural concepts are on the canvas; stacks stay collapsed until you expand them or follow a focus link into them. Use <b>Collapse all</b> for the pure concept map.</p>';
	}

	function ensureDepStacksOpen(id) {
		var oc = ownerConceptOf[id];
		if (oc) state.expandedConcepts[oc] = true;
		incidentEdges(id).forEach(function (e) {
			if (!focusEdgePasses(e, id)) return;
			if (ownerConceptOf[e.source])
				state.expandedConcepts[ownerConceptOf[e.source]] = true;
			if (ownerConceptOf[e.target])
				state.expandedConcepts[ownerConceptOf[e.target]] = true;
		});
		hop2Edges(id).forEach(function (h) {
			if (ownerConceptOf[h.via])
				state.expandedConcepts[ownerConceptOf[h.via]] = true;
			if (ownerConceptOf[h.far])
				state.expandedConcepts[ownerConceptOf[h.far]] = true;
		});
	}
	function selectConcept(id) {
		state.selType = "concept";
		state.selId = id;
		refresh();
		renderInspector();
	}
	function selectInstance(id) {
		var n = nodeById[id];
		if (!n) return;
		state.selType = "instance";
		state.selId = id;
		ensureDepStacksOpen(id);
		refresh();
		renderInspector();
	}
	function clearAll() {
		state.selType = null;
		state.selId = null;
		refresh();
		renderInspector();
	}
	function resetPromptSkills() {
		var node = nodeById[state.selId];
		if (!node || node.type !== "definition") return;
		promptStateFor(node).skills = effectiveSkillNames(node.detail);
		refresh();
		renderInspector();
	}

	// ---------- wiring (event delegation handles re-rendered nodes) ----------
	svg.addEventListener("click", function (ev) {
		if (lastDragMoved) {
			lastDragMoved = false;
			return;
		}
		var bar = ev.target.closest ? ev.target.closest(".stack-bar") : null;
		if (bar) {
			ev.stopPropagation();
			var cid = bar.getAttribute("data-concept-bar");
			state.expandedConcepts[cid] = !state.expandedConcepts[cid];
			refresh();
			renderInspector();
			return;
		}
		var inst = ev.target.closest ? ev.target.closest(".inst-node") : null;
		if (inst) {
			ev.stopPropagation();
			var iid = inst.getAttribute("data-id");
			if (state.selType === "instance" && state.selId === iid) {
				clearAll();
				return;
			}
			selectInstance(iid);
			return;
		}
		var conc = ev.target.closest ? ev.target.closest(".concept-box") : null;
		if (conc) {
			ev.stopPropagation();
			var cid2 = conc.getAttribute("data-id");
			if (state.selType === "concept" && state.selId === cid2) clearAll();
			else selectConcept(cid2);
			return;
		}
		// Empty canvas background clears focus back to zero arrows.
		state.selType = null;
		state.selId = null;
		refresh();
		renderInspector();
	});

	document.querySelectorAll("#collapse-all").forEach(function (b) {
		b.addEventListener("click", function () {
			state.expandedConcepts = {};
			state.selType = null;
			state.selId = null;
			refresh();
			renderInspector();
		});
	});
	document.getElementById("expand-all").addEventListener("click", function () {
		Object.keys(CHILDREN_OF).forEach(function (cid) {
			state.expandedConcepts[cid] = true;
		});
		refresh();
		renderInspector();
	});
	document
		.getElementById("theme-toggle")
		.addEventListener("click", function () {
			var root = document.documentElement;
			var dark = root.getAttribute("data-theme") !== "dark";
			root.setAttribute("data-theme", dark ? "dark" : "light");
			this.setAttribute("aria-pressed", dark ? "true" : "false");
		});
	inspector.addEventListener("click", function (ev) {
		var t = ev.target;
		var inst = t.closest ? t.closest("[data-inst]") : null;
		var conc = t.closest ? t.closest("[data-concept]") : null;
		if (t.closest && t.closest("#reset-sim")) {
			resetPromptSkills();
			return;
		}
		if (t.closest && t.closest("#trace-reset")) {
			clearAll();
			return;
		}
		if (t.closest && t.closest("#toggle-concept-stack")) {
			var bc = t.closest("#toggle-concept-stack");
			var cid = bc.getAttribute("data-cid");
			state.expandedConcepts[cid] = !state.expandedConcepts[cid];
			refresh();
			renderInspector();
			return;
		}
		if (inst) {
			selectInstance(inst.getAttribute("data-inst"));
			return;
		}
		if (conc) {
			selectConcept(conc.getAttribute("data-concept"));
			return;
		}
		if (t.closest && t.closest("#copy-prompt")) {
			var ta = document.getElementById("prompt-preview");
			var status = document.getElementById("copy-status");
			var done = function (msg) {
				if (status) status.textContent = msg;
			};
			function fallback() {
				try {
					ta.focus();
					ta.select();
					document.execCommand("copy");
					done("Selected - press Ctrl+C");
				} catch (e2) {
					done("Select the text and press Ctrl+C");
				}
			}
			try {
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(ta.value).then(
						function () {
							done("Copied");
						},
						function () {
							fallback();
						},
					);
				} else fallback();
			} catch (e) {
				fallback();
			}
		}
	});
	inspector.addEventListener("change", function (ev) {
		var t = ev.target;
		var node = nodeById[state.selId];
		if (!node || node.type !== "definition") return;
		var ps = promptStateFor(node);
		if (t.id === "prompt-action") {
			ps.action = t.value;
			renderInspector();
			return;
		}
		var checkedValues = function (cls) {
			return Array.prototype.filter
				.call(inspector.querySelectorAll("." + cls), function (el) {
					return el.checked;
				})
				.map(function (el) {
					return el.value;
				});
		};
		if (t.classList && t.classList.contains("prompt-skill"))
			ps.skills = checkedValues("prompt-skill");
		else if (t.id === "prompt-model") ps.model = t.value;
		else if (t.classList && t.classList.contains("prompt-mcp"))
			ps.mcp = checkedValues("prompt-mcp");
		else return;
		refresh();
		renderInspector();
	});
	document.addEventListener("keydown", function (ev) {
		if (ev.key === "Escape") clearAll();
	});

	// ---------- pan / zoom ----------
	function applyTransform() {
		viewport.setAttribute(
			"transform",
			"translate(" + state.tx + "," + state.ty + ") scale(" + state.k + ")",
		);
	}
	function fit() {
		state.k = 1;
		state.tx = 0;
		state.ty = 0;
		applyTransform();
	}
	function zoomAt(cx, cy, factor) {
		var nk = Math.max(0.3, Math.min(3.2, state.k * factor));
		var f = nk / state.k;
		state.tx = cx - (cx - state.tx) * f;
		state.ty = cy - (cy - state.ty) * f;
		state.k = nk;
		applyTransform();
	}
	document.getElementById("zoom-fit").addEventListener("click", fit);
	document.getElementById("zoom-in").addEventListener("click", function () {
		zoomAt(744, 420, 1.25);
	});
	document.getElementById("zoom-out").addEventListener("click", function () {
		zoomAt(744, 420, 0.8);
	});
	var drag = null;
	var lastDragMoved = false;
	svg.addEventListener("pointerdown", function (ev) {
		lastDragMoved = false;
		drag = {
			x: ev.clientX,
			y: ev.clientY,
			tx: state.tx,
			ty: state.ty,
			moved: false,
			onNode: !!(
				ev.target.closest && ev.target.closest(".node, .inst-node, .stack-bar")
			),
		};
	});
	svg.addEventListener("pointermove", function (ev) {
		if (!drag) return;
		var dx = ev.clientX - drag.x,
			dy = ev.clientY - drag.y;
		if (Math.abs(dx) + Math.abs(dy) > 4) {
			drag.moved = true;
			svg.classList.add("dragging");
		}
		if (drag.moved) {
			if (!drag.captured) {
				drag.captured = true;
				try {
					svg.setPointerCapture(ev.pointerId);
				} catch (e) {}
			}
			var scale = (svg.clientWidth || MAP_W) / MAP_W;
			state.tx = drag.tx + dx / scale;
			state.ty = drag.ty + dy / scale;
			applyTransform();
		}
	});
	function endDrag() {
		lastDragMoved = !!(drag && drag.moved);
		drag = null;
		svg.classList.remove("dragging");
	}
	svg.addEventListener("pointerup", endDrag);
	svg.addEventListener("pointercancel", endDrag);

	refresh();
	fit();
	renderInspector();
})();
