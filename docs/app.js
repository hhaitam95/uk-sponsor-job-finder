(() => {
  const pageSize = 50;
  let dashboard = { summary: {}, sponsors: [], jobs: [], discovery_candidates: [] };
  let filteredSponsors = [];
  let page = 0;
  let freshJobs = [];
  let freshAvailable = false;
  const activeJobs = () => freshJobs.filter(job => {
    const until = Date.parse(job.verified_until || "");
    const expires = job.valid_through ? Date.parse(job.valid_through) : Infinity;
    return job.scan_status === "current" && Number.isFinite(until) && until > Date.now() && expires > Date.now();
  });

  const byId = (id) => document.getElementById(id);
  const number = (value) => new Intl.NumberFormat().format(value || 0);
  const safeDate = (value) => {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
  };
  const make = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const safeLink = (url, label, className = "link-primary") => {
    if (!url || !/^https?:\/\//i.test(url)) return make("span", "Not found yet", "text-secondary");
    const link = make("a", label || "Open careers page", className);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  };

  function statusBadge(status) {
    const labels = {
      source_configured: ["Source configured", "text-bg-success"],
      candidate_found: ["Candidate found · review", "text-bg-warning"],
      manual_lead: ["Manual lead", "text-bg-info"],
      needs_research: ["Needs research", "text-bg-light text-dark border"],
    };
    const [label, colour] = labels[status] || ["Unknown", "text-bg-secondary"];
    return make("span", label, `badge rounded-pill ${colour}`);
  }

  function renderSummary() {
    const summary = dashboard.summary || {};
    byId("stat-sponsors").textContent = number(summary.total_sponsors);
    byId("stat-configured").textContent = number(summary.configured_sources);
    byId("stat-candidates").textContent = number(summary.candidate_pages);
    byId("stat-research").textContent = number(summary.needs_research);
    byId("stat-jobs").textContent = number(activeJobs().length);
    byId("updated-at").textContent = safeDate(dashboard.generated_at);
    byId("register-file").textContent = dashboard.register_file || "";
  }

  function applyFilters() {
    const query = byId("sponsor-search").value.trim().toLocaleLowerCase();
    const status = byId("status-filter").value;
    filteredSponsors = (dashboard.sponsors || []).filter((item) => {
      const haystack = [item.sponsor_name, item.town_city, item.county, item.company_name, item.ats]
        .filter(Boolean).join(" ").toLocaleLowerCase();
      return (!query || haystack.includes(query)) && (status === "all" || item.careers_status === status);
    });
    page = 0;
    renderSponsors();
  }

  function renderSponsors() {
    const body = byId("sponsors-body");
    body.replaceChildren();
    const pages = Math.max(1, Math.ceil(filteredSponsors.length / pageSize));
    page = Math.min(page, pages - 1);
    const start = page * pageSize;
    const rows = filteredSponsors.slice(start, start + pageSize);

    if (!rows.length) {
      const tr = make("tr");
      const td = make("td", "No sponsors match these filters.", "text-center text-secondary py-5");
      td.colSpan = 5;
      tr.append(td);
      body.append(tr);
    }

    for (const item of rows) {
      const tr = make("tr");
      const name = make("td");
      name.append(make("div", item.sponsor_name, "fw-semibold"));
      if (item.company_name && item.company_name !== item.sponsor_name) {
        name.append(make("div", item.company_name, "small text-secondary"));
      }
      const location = make("td", [item.town_city, item.county].filter(Boolean).join(", "));
      location.className = "text-secondary small";
      const careers = make("td");
      careers.append(safeLink(item.careers_url, item.ats ? `Open ${item.ats} source` : "Open candidate"));
      if (item.discovery_confidence && item.discovery_confidence !== "configured") {
        careers.append(make("div", `${item.discovery_confidence} confidence`, "small text-secondary mt-1"));
      }
      const status = make("td");
      status.append(statusBadge(item.careers_status));
      const count = make("td", number(item.matching_job_count), "text-end fw-semibold tabular-nums");
      tr.append(name, location, careers, status, count);
      body.append(tr);
    }

    byId("sponsor-count").textContent = `Showing ${rows.length ? start + 1 : 0}–${start + rows.length} of ${number(filteredSponsors.length)} sponsors`;
    byId("page-status").textContent = `Page ${page + 1} of ${pages}`;
    byId("prev-page").disabled = page <= 0;
    byId("next-page").disabled = page >= pages - 1;
  }

  function renderJobs() {
    const body = byId("jobs-body");
    body.replaceChildren();
    const allActive = activeJobs();
    const ageFilter = byId("job-age").value;
    const jobs = allActive.filter(job => {
      if (ageFilter === "all") return true;
      const date = Date.parse(job.date_posted || "");
      if (ageFilter === "unknown") return !Number.isFinite(date);
      const age = Date.now() - date;
      return Number.isFinite(date) && age >= 0 && age <= Number(ageFilter) * 86400000;
    });
    byId("stat-jobs").textContent = number(allActive.length);
    byId("job-age-count").textContent = `${number(jobs.length)} of ${number(allActive.length)} active matches`;
    byId("fresh-status").textContent = !freshAvailable ? "Fresh scan unavailable. Historical jobs are hidden." : allActive.length ? `Latest verification: ${safeDate(allActive.map(j => j.last_verified_at).sort().at(-1))}.` : "No recently verified matches to display.";
    const counts = new Map();
    for (const job of allActive) { const key = (job.sponsor_name || "").toLowerCase(); counts.set(key, (counts.get(key) || 0) + 1); }
    for (const sponsor of dashboard.sponsors || []) sponsor.matching_job_count = counts.get((sponsor.sponsor_name || "").toLowerCase()) || 0;
    if (!jobs.length) {
      const tr = make("tr");
      const td = make("td", allActive.length ? "No verified jobs match this posting-age filter. Try all recently verified." : "No currently verified vacancies to show. Expired and unverified listings are hidden.", "text-center text-secondary py-4");
      td.colSpan = 5;
      tr.append(td);
      body.append(tr);
      return;
    }
    for (const job of jobs) {
      const tr = make("tr");
      const employer = make("td");
      employer.append(make("div", job.company || job.sponsor_name, "fw-semibold"));
      if (job.sponsor_name) employer.append(make("div", job.sponsor_name, "small text-secondary"));
      const position = make("td");
      position.append(make("div", job.title, "fw-semibold"));
      const sourceLabel = job.source_type === "manual" ? "Manually researched" : job.source_type === "discovery" ? "Discovered feed · unverified" : "Configured careers feed";
      position.append(make("span", "Checked employer listing", "small text-secondary"));
      if (job.date_posted) {
        const age = Date.now() - Date.parse(job.date_posted);
        if (age >= 0 && age <= 86400000) position.append(make("div", "Posted within 24 hours", "small fw-semibold text-success"));
        position.append(make("div", `Posted: ${safeDate(job.date_posted)}`, "small text-secondary"));
      } else position.append(make("div", "Posting date unknown", "small text-secondary"));
      position.append(make("div", `Checked: ${safeDate(job.last_verified_at)}`, "small text-secondary"));
      const location = make("td", job.location || "Not specified", "small text-secondary");
      const match = make("td");
      if (job.match_score !== null && job.match_score !== undefined) {
        match.append(make("span", `${job.match_score}/100`, "score-pill"));
      } else {
        match.append(make("span", job.priority || "Manual lead", "badge text-bg-info"));
      }
      const apply = make("td");
      apply.append(safeLink(job.url, "Apply on employer site"));
      apply.append(make("div", job.availability_evidence || "", "small text-secondary"));
      if (job.careers_source) apply.append(make("div", "Careers source", "small text-secondary mt-1"));
      tr.append(employer, position, location, match, apply);
      body.append(tr);
      if (job.fit_note || job.sponsorship_caveat) {
        const detailRow = make("tr", undefined, "job-detail-row");
        const detailCell = make("td");
        detailCell.colSpan = 5;
        if (job.fit_note) detailCell.append(make("div", job.fit_note, "small mb-1"));
        if (job.sponsorship_caveat) detailCell.append(make("div", job.sponsorship_caveat, "small text-secondary"));
        detailRow.append(detailCell);
        body.append(detailRow);
      }
    }
  }

  function renderReviewList() {
    const items = (dashboard.discovery_candidates || []).filter((item) => item.candidate);
    const container = byId("review-list");
    container.replaceChildren();
    byId("review-count").textContent = `${items.length} to review`;
    if (!items.length) {
      container.append(make("p", "No discovery candidates loaded yet.", "text-secondary mb-0"));
      return;
    }
    for (const item of items) {
      const candidate = item.candidate;
      const row = make("div", undefined, "review-item");
      const left = make("div");
      left.append(make("div", item.sponsor_name, "fw-semibold"));
      left.append(make("div", candidate.result_title || candidate.candidate_type, "small text-secondary"));
      if (candidate.reasons && candidate.reasons.length) {
        left.append(make("div", candidate.reasons.join(" · "), "small text-secondary mt-1"));
      }
      const right = make("div", undefined, "text-md-end");
      right.append(make("div", candidate.confidence + " confidence", "small text-secondary mb-1"));
      right.append(safeLink(candidate.candidate_url, "Review candidate"));
      row.append(left, right);
      container.append(row);
    }
  }

  async function loadFresh() {
    try {
      const response = await fetch("./data/fresh-jobs.json", { cache: "no-store" });
      if (!response.ok) throw new Error("Fresh scan unavailable");
      const rows = await response.json();
      if (!Array.isArray(rows)) throw new Error("Invalid fresh scan");
      freshJobs = rows;
      freshAvailable = true;
    } catch (error) { freshJobs = []; freshAvailable = false; }
    renderJobs();
  }

  async function init() {
    byId("job-age").addEventListener("change", renderJobs);
    await loadFresh();
    setInterval(() => { renderJobs(); if (filteredSponsors.length) renderSponsors(); }, 60000);
    setInterval(loadFresh, 300000);
    // Fetch the larger sponsor directory separately; applications render first.
    try {
      const response = await fetch("./data/dashboard.json", { cache: "no-store" });
      if (!response.ok) throw new Error(`Dashboard data unavailable (${response.status})`);
      dashboard = await response.json();
      renderSummary();
      renderJobs();
      applyFilters();
      renderReviewList();
    } catch (error) {
      byId("sponsors-body").replaceChildren();
      const tr = make("tr");
      const td = make("td", error.message + ". Run the GitHub Actions workflow to generate the site data.", "text-center text-danger py-5");
      td.colSpan = 5;
      tr.append(td);
      byId("sponsors-body").append(tr);
      byId("updated-at").textContent = "Not generated";
    }
  }

  byId("sponsor-search").addEventListener("input", applyFilters);
  byId("status-filter").addEventListener("change", applyFilters);
  byId("prev-page").addEventListener("click", () => { if (page > 0) { page -= 1; renderSponsors(); } });
  byId("next-page").addEventListener("click", () => { page += 1; renderSponsors(); });
  init();
})();
