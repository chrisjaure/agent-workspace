```space-lua
function todoChart()
  local rows = query[[from p = index.pages("todo") select {name = p.name, status = p.status, opened = p.opened, resolved = p.resolved}]]
  local open, done = 0, 0
  local openedBy, resolvedBy, dates = {}, {}, {}
  local seen = {}
  for i = 1, #rows do
    local r = rows[i]
    if r.status == "done" then done = done + 1 else open = open + 1 end
    local op, re = nil, nil
    if r.opened ~= nil then op = tostring(r.opened) end
    if r.resolved ~= nil then re = tostring(r.resolved) end
    if op then openedBy[op] = (openedBy[op] or 0) + 1 end
    if re then resolvedBy[re] = (resolvedBy[re] or 0) + 1 end
    for _, d in ipairs({op, re}) do
      if d and d ~= "nil" and not seen[d] then seen[d] = true table.insert(dates, d) end
    end
  end
  table.sort(dates)
  local function ord(iso)
    local s = tostring(iso)
    local i1 = s:find("-", 1, true)
    local i2 = s:find("-", i1 + 1, true)
    local y = tonumber(s:sub(1, i1 - 1))
    local m = tonumber(s:sub(i1 + 1, i2 - 1))
    local d = tonumber(s:sub(i2 + 1))
    if m <= 2 then y = y - 1 m = m + 12 end
    return y * 365 + math.floor(y / 4) - math.floor(y / 100) + math.floor(y / 400) + math.floor((153 * (m - 3) + 2) / 5) + d
  end
  local total = math.max(1, open + done)
  local W, H = 560, 54
  local ow = math.floor(W * open / total)
  local parts = {"<svg width='" .. W .. "' height='" .. H .. "' role='img' aria-label='Open vs done'>"}
  parts[#parts + 1] = "<text x='0' y='14' font-size='12'>Open " .. open .. " (" .. math.floor(100 * open / total + 0.5) .. "%)</text>"
  parts[#parts + 1] = "<text x='" .. (ow + 8) .. "' y='14' font-size='12'>Done " .. done .. " (" .. math.floor(100 * done / total + 0.5) .. "%)</text>"
  parts[#parts + 1] = "<rect x='0' y='20' width='" .. ow .. "' height='24' fill='#4a7dd4'/>"
  parts[#parts + 1] = "<rect x='" .. ow .. "' y='20' width='" .. (W - ow) .. "' height='24' fill='#43a06b'/>"
  parts[#parts + 1] = "<text x='0' y='54' font-size='11' fill='#666'>" .. total .. " todos total</text></svg>"
  if #dates > 0 then
    local TW, TH = 560, 190
    local padL, padB, padT = 28, 22, 26
    local function X(d) return padL + (ord(d) - ord(dates[1])) * (TW - padL - 70) / math.max(1, ord(dates[#dates]) - ord(dates[1])) end
    local function Y(n) return padT + (1 - n / total) * (TH - padT - padB) end
    parts[#parts + 1] = "<svg width='" .. TW .. "' height='" .. (TH + 18) .. "' role='img' aria-label='Cumulative opened vs done over time'>"
    parts[#parts + 1] = "<text x='0' y='14' font-size='12'>Cumulative over time</text>"
    parts[#parts + 1] = "<line x1='" .. padL .. "' y1='" .. Y(0) .. "' x2='" .. (TW - 60) .. "' y2='" .. Y(0) .. "' stroke='#bbb'/>"
    parts[#parts + 1] = "<text x='0' y='" .. (Y(0) + 4) .. "' font-size='11' fill='#666'>0</text>"
    parts[#parts + 1] = "<text x='0' y='" .. (Y(total) + 4) .. "' font-size='11' fill='#666'>" .. total .. "</text>"
    local co, cd = 0, 0
    local po, pd = {}, {}
    po[1] = "<polyline fill='none' stroke='#4a7dd4' stroke-width='2' points='"
    pd[1] = "<polyline fill='none' stroke='#43a06b' stroke-width='2' points='"
    local function pt(t, d, n) t[#t + 1] = string.format("%.1f,%.1f ", X(d), Y(n)) end
    pt(po, dates[1], 0) pt(pd, dates[1], 0)
    for i = 1, #dates do
      local d = dates[i]
      co = co + (openedBy[d] or 0) cd = cd + (resolvedBy[d] or 0)
      pt(po, d, co) pt(pd, d, cd)
    end
    po[#po + 1] = "'/>" pd[#pd + 1] = "'/>"
    parts[#parts + 1] = po[1] .. table.concat(po, "", 2)
    parts[#parts + 1] = pd[1] .. table.concat(pd, "", 2)
    parts[#parts + 1] = "<circle cx='" .. string.format("%.1f", X(dates[#dates])) .. "' cy='" .. string.format("%.1f", Y(co)) .. "' r='3' fill='#4a7dd4'/>"
    parts[#parts + 1] = "<circle cx='" .. string.format("%.1f", X(dates[#dates])) .. "' cy='" .. string.format("%.1f", Y(cd)) .. "' r='3' fill='#43a06b'/>"
    parts[#parts + 1] = "<line x1='" .. (TW - 130) .. "' y1='" .. (padT + 2) .. "' x2='" .. (TW - 106) .. "' y2='" .. (padT + 2) .. "' stroke='#4a7dd4' stroke-width='2'/><text x='" .. (TW - 100) .. "' y='" .. (padT + 6) .. "' font-size='11'>opened (" .. co .. ")</text>"
    parts[#parts + 1] = "<line x1='" .. (TW - 130) .. "' y1='" .. (padT + 18) .. "' x2='" .. (TW - 106) .. "' y2='" .. (padT + 18) .. "' stroke='#43a06b' stroke-width='2'/><text x='" .. (TW - 100) .. "' y='" .. (padT + 22) .. "' font-size='11'>resolved (" .. cd .. ")</text>"
    parts[#parts + 1] = "<text x='" .. padL .. "' y='" .. (TH + 12) .. "' font-size='11' fill='#666'>" .. dates[1] .. "</text>"
    parts[#parts + 1] = "<text x='" .. (TW - 128) .. "' y='" .. (TH + 12) .. "' font-size='11' fill='#666'>" .. dates[#dates] .. "</text>"
    parts[#parts + 1] = "</svg>"
  end
  return widget.html(table.concat(parts))
end
```
