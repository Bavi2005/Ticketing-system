import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import axios from "axios";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Download,
  FileText,
  Image,
  Paperclip,
  BellRing,
  Building2,
  BarChart3,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  Clock3,
  Fan,
  Flame,
  Gauge,
  LayoutDashboard,
  Layers3,
  ListFilter,
  LogOut,
  MapPin,
  Plus,
  Search,
  ShieldCheck,
  Ticket,
  Video,
  X,
  RefreshCw,
  Menu,
  PanelLeftClose,
  Settings,
  UserCircle,
} from "lucide-react";
import "./App.css";
import PasswordInput from "./components/PasswordInput";
import { roleName } from "./utils/roles";
import { compareNames, groupAccountsByRegion, groupByRegion } from "./utils/regionSorting";
import StaffSettings from "./components/StaffSettings";
import OperatorDataSettings from "./components/OperatorDataSettings";
import OperatorControlCenter from "./components/OperatorControlCenter";
import ReportingPanel from "./components/ReportingPanel";

const api = axios.create({ baseURL: import.meta.env.VITE_API_URL || "" });
const categories = [
  "HVAC",
  "CCTV",
  "Fire Alarm",
  "CACS",
  "Gas System",
  "Elevator",
];
const icons = [Fan, Video, BellRing, Gauge, Flame, Layers3];
const priorities = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];
const statuses = ["IN_PROGRESS", "WAITING", "RESOLVED", "CLOSED"];
const metrics = [
  ["total", "Total Tickets", Ticket, "blue"],
  ["unresolved", "Total Unresolved Tickets", Clock3, "amber"],
  ["resolved", "Total Resolved Tickets", CircleCheck, "lavender"],
  ["missed", "Total Missed SLA", BellRing, "rose"],
  ["within", "Total Within SLA", ShieldCheck, "violet"],
];
const label = (value) => value.replaceAll("_", " ").toLowerCase();
const maskReference = (ref) => ref || "";
const initials = (name = "") =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase() || "ED";
const dateText = (value) =>
  new Date(value).toLocaleString("en-MY", {
    timeZone: "Asia/Kuala_Lumpur",
    dateStyle: "medium",
    timeStyle: "short",
  });
const API_BASE = import.meta.env.VITE_API || "";
const isImage = (mime) => mime?.startsWith("image/");
const fileUrl = (filename) => `${API_BASE}/uploads/${filename}`;
function AttachmentList({ attachments }) {
  if (!attachments?.length) return null;
  return (
    <div className="attachment-list">
      {attachments.map((a) => (
        <div key={a.id} className="attachment-item">
          {isImage(a.mimeType) ? (
            <a href={fileUrl(a.filename)} target="_blank" rel="noopener noreferrer" className="attachment-thumb">
              <img src={fileUrl(a.filename)} alt={a.originalName} />
            </a>
          ) : (
            <a href={fileUrl(a.filename)} target="_blank" rel="noopener noreferrer" className="attachment-file">
              <FileText size={20} />
              <span>{a.originalName}</span>
            </a>
          )}
          <div className="attachment-actions">
            <small>{a.originalName}</small>
            <a href={fileUrl(a.filename)} download={a.originalName} className="attachment-download" onClick={(e) => e.stopPropagation()}>
              <Download size={14} /> Download
            </a>
          </div>
        </div>
      ))}
    </div>
  );
}
const dateKey = (d) => d.toISOString().slice(0, 10);
function rangeFor(preset) {
  // Work with calendar dates in Malaysia (UTC+8), matching the API boundaries.
  const now = new Date(Date.now() + 8 * 3600000);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  const day = new Date(Date.UTC(y, m, d));
  if (preset === "all") return { from: "", to: "" };
  if (preset === "today") {
    const today = dateKey(day);
    return { from: today, to: today };
  }
  if (preset === "yesterday") {
    const yesterday = dateKey(new Date(day.getTime() - 86400000));
    return { from: yesterday, to: yesterday };
  }
  if (preset === "week") {
    const mondayOffset = (day.getUTCDay() + 6) % 7;
    const thisMonday = new Date(day.getTime() - mondayOffset * 86400000);
    const lastMonday = new Date(thisMonday.getTime() - 7 * 86400000);
    const lastSunday = new Date(thisMonday.getTime() - 86400000);
    return { from: dateKey(lastMonday), to: dateKey(lastSunday) };
  }
  if (preset === "last")
    return {
      from: dateKey(new Date(Date.UTC(y, m - 1, 1))),
      to: dateKey(new Date(Date.UTC(y, m, 0))),
    };
  return {
    from: dateKey(new Date(Date.UTC(y, preset === "year" ? 0 : m, 1))),
    to: dateKey(now),
  };
}
const initialFilters = () => ({
  preset: "today",
  ...rangeFor("today"),
  zone: "",
  branchId: "",
});
function storedSession() {
  try {
    const s = JSON.parse(localStorage.getItem("ticketSession"));
    return s?.token && s?.user ? s : null;
  } catch {
    return null;
  }
}
function Brand() {
  return (
    <div className="brand">
      <div className="brand-icon">
        <Activity size={24} />
      </div>
      <div>
        engine<span>desk</span>
        <small>ENGINEERING OPERATIONS</small>
      </div>
    </div>
  );
}
export default function App() {
  useEffect(() => {
    document.documentElement.dataset.theme = "light";
    try {
      localStorage.setItem("engineDeskTheme", "light");
    } catch {
      /* Light mode remains active without browser storage. */
    }
  }, []);
  const [session, setSession] = useState(storedSession);
  const [staffVersion, setStaffVersion] = useState(0);
  const [page, setPage] = useState(location.hash.slice(1) || "overview");
  const [filters, setFilters] = useState(initialFilters);
  const [registerSearch, setRegisterSearch] = useState("");
  const [metric, setMetric] = useState("total"),
    [category, setCategory] = useState(null);
  const [data, setData] = useState(null),
    [assignments, setAssignments] = useState([]),
    [metadata, setMetadata] = useState(null),
    [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [createdTicket, setCreatedTicket] = useState(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false),
    [profileOpen, setProfileOpen] = useState(false),
    [periodOpen, setPeriodOpen] = useState(false);
  const profileMenu = useRef(null);
  const profileTrigger = useRef(null);
  const [profilePosition, setProfilePosition] = useState(null);
  const periodMenu = useRef(null);
  const requestId = useRef(0);
  const loadedScope = useRef("");
  const headers = { Authorization: `Bearer ${session?.token}` };
  const logout = useCallback(() => {
    requestId.current++;
    localStorage.removeItem("ticketSession");
    setSession(null);
    setData(null);
    setAssignments([]);
    setMetadata(null);
    setSelected(null);
    setFilters(initialFilters());
    setRegisterSearch("");
    setMetric("total");
    setCategory(null);
    setNotice("");
    setCreatedTicket(null);
    window.location.assign("#overview");
  }, []);
  const navigate = (p) => {
    setRegisterSearch("");
    window.location.assign(`#${p}`);
    setPage(p);
    setNotice("");
    setCreatedTicket(null);
    setPeriodOpen(false);
  };
  useEffect(() => {
    const change = () => setPage(location.hash.slice(1) || "overview");
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    const close = (event) => {
      if (profileMenu.current?.contains(event.target)) return;
      setProfileOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  useLayoutEffect(() => {
    if (!profileOpen) return undefined;

    // Keep the menu anchored to its trigger even when the page scrolls.
    const positionMenu = () => {
      const trigger = profileTrigger.current;
      if (!trigger) return;
      if (window.innerWidth <= 700) {
        // Mobile uses its existing fixed, full-width menu layout.
        setProfilePosition(null);
        return;
      }

      const rect = trigger.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const availableRight = window.innerWidth - rect.right - 24;
      const beside = sidebarCollapsed && availableRight >= 180;
      setProfilePosition({
        position: "fixed",
        top: "auto",
        right: "auto",
        left: beside ? rect.right + 12 : rect.left,
        bottom: beside
          ? Math.max(8, viewportHeight - rect.bottom)
          : Math.max(8, viewportHeight - rect.top + 12),
        width: beside ? Math.min(268, availableRight) : rect.width,
        maxHeight: beside
          ? Math.max(80, viewportHeight - 16)
          : Math.max(80, rect.top - 24),
      });
    };

    positionMenu();
    window.addEventListener("scroll", positionMenu, true);
    window.addEventListener("resize", positionMenu);
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setProfileOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("scroll", positionMenu, true);
      window.removeEventListener("resize", positionMenu);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [profileOpen, sidebarCollapsed]);
  useEffect(() => {
    const close = (event) => {
      if (!periodMenu.current?.contains(event.target)) setPeriodOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  const load = useCallback(async () => {
    if (!session) return;
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    const scopeKey = JSON.stringify([
      session.token,
      filters,
      page === "overview" ? "total" : metric,
    ]);
    if (loadedScope.current !== scopeKey) setData(null);
    try {
      const params = {
        from: filters.from || undefined,
        to: filters.to || undefined,
        zone: filters.zone || undefined,
        branchId: filters.branchId || undefined,
        metric: page === "overview" ? "total" : metric,
        status: filters.status || undefined,
        priority: filters.priority || undefined,
      };
      const config = {
        headers: { Authorization: `Bearer ${session.token}` },
        params,
      };
      const [tickets, summary, meta, me, assigned] = await Promise.all([
        api.get("/api/tickets", config),
        api.get("/api/tickets/dashboard", config),
        api.get("/api/tickets/metadata", config),
        api.get("/api/auth/me", config),
        api.get("/api/tickets/assignments", { headers: config.headers }),
      ]);
      if (id === requestId.current) {
        loadedScope.current = scopeKey;
        setData({ tickets: tickets.data, summary: summary.data });
        setAssignments(assigned.data);
        setSelected((previous) =>
          previous
            ? tickets.data.find((t) => t.id === previous.id) || assigned.data.find((t) => t.id === previous.id) || null
            : null,
        );
        setMetadata(meta.data);
        if (JSON.stringify(me.data) !== JSON.stringify(session.user)) {
          const updated = { ...session, user: me.data };
          localStorage.setItem("ticketSession", JSON.stringify(updated)); setSession(updated);
        }
      }
    } catch (e) {
      if (id === requestId.current) {
        if (e.response?.status === 401) logout();
        else
          setError(
            e.response?.data?.message ||
              "Unable to load operations. Please retry.",
          );
      }
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [session, filters, metric, page, logout]);
  useEffect(() => {
    // Synchronise server data with the selected reporting scope.
    // eslint-disable-next-line react/set-state-in-effect
    load();
  }, [load]);
  useEffect(() => {
    if (!session) return;
    const timer = setInterval(
      load,
      15000,
    );
    return () => clearInterval(timer);
  }, [load, session]);
  if (!session && page === "reporting") return <main className="public-report"><div className="public-report-head"><Brand/><button className="primary" onClick={() => navigate("overview")}>Sign in</button></div><ReportingPanel api={api}/></main>;
  if (!session)
    return (
      <Login
        onLogin={(s) => {
          localStorage.setItem("ticketSession", JSON.stringify(s));
          setFilters(initialFilters());
          setSession(s);
        }}
      />
    );
  const hq = session.user.role === "HQ_ADMIN",
    operator = session.user.role === "OPERATOR",
    manager = session.user.role !== "STAFF";
  const drill = (key) => {
    setMetric(key);
    setCategory(null);
    navigate("tickets");
  };
  const title =
    {
      overview: operator ? "System control" : manager ? "Operations overview" : "My service desk",
      tickets: manager ? "Ticket register" : "My ticket",
      new: "Raise a service ticket",
      profile: "Profile details",
      reporting: "Reporting",
      users: "Access control",
    }[page] || "Operations overview";
  return (
    <div className={`shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <aside className="sidebar">
        <div className="sidebar-head">
          <Brand />
          <button
            className="sidebar-toggle"
            aria-label={
              sidebarCollapsed ? "Open navigation" : "Close navigation"
            }
            aria-pressed={sidebarCollapsed}
            onClick={() => setSidebarCollapsed((value) => !value)}
          >
            {sidebarCollapsed ? (
              <Menu size={18} />
            ) : (
              <PanelLeftClose size={18} />
            )}
          </button>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <nav aria-label="Main navigation">
          {[
            [
              "overview",
              LayoutDashboard,
              manager ? "Overview" : "My dashboard",
            ],
            ["tickets", Ticket, manager ? "Ticket register" : "My ticket"],
            ["new", Plus, "Raise a ticket"],
            ["reporting", BarChart3, "Reporting"],
          ]

            .map(([key, Icon, name]) => (
              <button
                key={key}
                className={page === key ? "nav-active" : ""}
                aria-current={page === key ? "page" : undefined}
                onClick={() => {
                  setCategory(null);
                  setMetric("total");
                  navigate(key);
                }}
                title={name}
              >
                <Icon size={18} />
                <span>{name}</span>
                {page === key && <span className="nav-dot" />}
              </button>
            ))}
        </nav>
        <div className="sidebar-profile profile-menu" ref={profileMenu}>
          <button
            ref={profileTrigger}
            className="profile-trigger"
            aria-label="Open profile menu"
            aria-haspopup="menu"
            aria-expanded={profileOpen}
            onClick={() => setProfileOpen((value) => !value)}
          >
            <span className="top-avatar">{initials(session.user.name)}</span>
            <span>
              <b>{session.user.name}</b>
              <small>
                {roleName(session.user.role)}
              </small>
            </span>
            <ChevronRight size={14} />
          </button>
          {profileOpen && (
            <div className="profile-dropdown" role="menu" style={profilePosition || undefined}>
              <div className="profile-card">
                <div className="avatar">{initials(session.user.name)}</div>
                <div>
                  <b>{session.user.name}</b>
                  <small>
                    {roleName(session.user.role)}
                  </small>
                </div>
              </div>
              <button
                role="menuitem"
                onClick={() => {
                  navigate("profile");
                  setProfileOpen(false);
                }}
              >
                <UserCircle size={17} /> Profile details
              </button>
              {manager && <button role="menuitem" onClick={() => { navigate("users"); setProfileOpen(false); }}><Settings size={17}/> Access control</button>}
              <button role="menuitem" className="logout-menu" onClick={logout}>
                <LogOut size={17} /> Log out
              </button>
            </div>
          )}
        </div>
      </aside>
      <main className="main">
        <div className="content">
          <header className="page-heading">
            <div>
              <p className="eyebrow">
                <span /> ENGINEERING SERVICE INTELLIGENCE
              </p>
              <h1>
                {title}
                <span>.</span>
              </h1>
              <p className="subtitle">
                {page === "overview"
                  ? manager
                    ? "Every system connected. Every service accounted for."
                    : "Follow your active service requests and their latest updates."
                  : page === "new"
                    ? "Tell us what needs attention. We’ll keep the resolution on track."
                    : "From the big picture to the details that matter."}
              </p>
            </div>
          </header>
          {notice && (
            <div className="notice" role="status">
              <CheckCheck size={17} />
              <span className="notice-message">{notice}</span>
              {createdTicket && (
                <button type="button" className="notice-view" onClick={() => setSelected(createdTicket)}>
                  View ticket <ArrowUpRight size={15} />
                </button>
              )}
              <button
                aria-label="Dismiss notification"
                onClick={() => { setNotice(""); setCreatedTicket(null); }}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {error && (
            <div className="error" role="alert">
              {error}
              <button onClick={load}>
                Retry <RefreshCw size={14} />
              </button>
            </div>
          )}
          {!["new", "profile", "users", "reporting"].includes(page) &&
            (manager || page !== "overview") && (
              <div className="period-toolbar">
                <div className="period-filter" ref={periodMenu}>
                  <button
                    className="period-filter-button"
                    aria-label="Filter reporting period"
                    aria-haspopup="true"
                    aria-expanded={periodOpen}
                    title="Reporting period"
                    onClick={() => setPeriodOpen((open) => !open)}
                  >
                    <ListFilter size={20} />
                  </button>
                  {periodOpen && (
                    <div className="period-menu">
                      <strong>Reporting period</strong>
                      {[
                        ["today", "Today"],
                        ["yesterday", "Yesterday"],
                        ["week", "Last week"],
                        ["month", "This month"],
                        ["last", "Last month"],
                        ["year", "This year"],
                        ["all", "All time"],
                        ["custom", "Custom range"],
                      ].map(([value, name]) => (
                        <button
                          key={value}
                          className={filters.preset === value ? "active" : ""}
                          onClick={() => {
                            setFilters({
                              ...filters,
                              preset: value,
                              ...(value === "custom" ? {} : rangeFor(value)),
                            });
                            if (value !== "custom") setPeriodOpen(false);
                          }}
                        >
                          {name}
                          {filters.preset === value && <CheckCheck size={15} />}
                        </button>
                      ))}
                      {filters.preset === "custom" && (
                        <div className="period-dates">
                          <label>
                            From
                            <input
                              aria-label="Start date"
                              type="date"
                              value={filters.from}
                              max={filters.to || undefined}
                              onChange={(e) =>
                                setFilters({ ...filters, from: e.target.value })
                              }
                            />
                          </label>
                          <label>
                            To
                            <input
                              aria-label="End date"
                              type="date"
                              value={filters.to}
                              min={filters.from || undefined}
                              onChange={(e) =>
                                setFilters({ ...filters, to: e.target.value })
                              }
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <button className="primary" onClick={() => navigate("new")}>
                  <Plus size={17} /> New ticket
                </button>
              </div>
            )}
          <details className="panel assignment-inbox">
            <summary><BellRing size={18}/> Assigned to you <b>{assignments.length}</b><span>Active tickets · all dates</span></summary>
            {assignments.length ? assignments.map((ticket) => <button className="assignment-item" key={ticket.id} onClick={() => setSelected(ticket)}><span><b>{ticket.reference}</b> · {ticket.title}</span><span>{label(ticket.status)} · {ticket.branch?.name}</span></button>) : <p className="muted">No active tickets assigned to you.</p>}
          </details>
          {manager && ["overview", "tickets"].includes(page) && <div className="register-filters panel manager-filters">
            {page === "tickets" && <TicketSearch value={registerSearch} onChange={setRegisterSearch} />}
            <label>Status<select aria-label="Filter tickets by status" value={filters.status || ""} onChange={(e) => setFilters({ ...filters, status: e.target.value })}><option value="">All statuses</option>{statuses.map((value) => <option key={value} value={value}>{label(value)}</option>)}</select></label>
            <label>Priority<select aria-label="Filter tickets by priority" value={filters.priority || ""} onChange={(e) => setFilters({ ...filters, priority: e.target.value })}><option value="">All priorities</option>{priorities.map((value) => <option key={value} value={value}>{label(value)}</option>)}</select></label>
            <button className="secondary" onClick={() => {
              setFilters({ ...filters, status: "", priority: "" });
              setRegisterSearch("");
            }}>Clear filters</button>
          </div>}
          {page === "users" && manager ? (
            <><StaffSettings
              key={staffVersion}
              api={api}
              headers={headers}
              user={session.user}
              metadata={metadata}
            />{operator && <OperatorDataSettings api={api} headers={headers} changed={() => { setStaffVersion((version) => version + 1); setSelected(null); load(); }} />}</>
          ) : page === "new" ? (
            <TicketForm
              metadata={metadata}
              user={session.user}
              headers={headers}
              done={(m, ticket) => {
                setFilters(initialFilters());
                setMetric("total");
                setCategory(null);
                navigate("tickets");
                setNotice(m);
                setCreatedTicket(ticket);
                load();
              }}
              cancel={() => navigate("overview")}
            />
          ) : page === "profile" ? (
            <><ProfileSettings
              session={session}
              headers={headers}
              back={() => navigate(manager ? "overview" : "tickets")}
              done={(nextSession) => {
                localStorage.setItem(
                  "ticketSession",
                  JSON.stringify(nextSession),
                );
                setSession(nextSession);
                setNotice("Profile details updated.");
              }}
            />{operator && <OperatorDataSettings api={api} headers={headers} changed={() => { setStaffVersion((version) => version + 1); setSelected(null); load(); }} />}</>
          ) : page === "reporting" ? (
            <ReportingPanel api={api} />
          ) : (
            <div
              className={`dashboard-layout ${manager && page === "overview" ? "manager-overview-layout" : "full-dashboard-layout"}`}
            >
              <div className="dashboard-main">
                {loading && !data ? (
                  <div className="loading panel" role="status">
                    <Activity className="spin" /> Synchronising your workspace…
                  </div>
                ) : (
                  data && (
                    <div key={page} className="page-enter">
                      {!manager && page === "overview" ? (
                        <>
                          <div className="dashboard-health-panel" aria-label="Ticket health">
                            <SlaHealth summary={data.summary} />
                            <SlaHealth summary={data.summary} resolution />
                          </div>
                          <MyDashboard
                            tickets={data.tickets}
                            summary={data.summary}
                            open={setSelected}
                            onFilter={(key) => {
                              setMetric(key);
                              setCategory(null);
                              navigate("tickets");
                            }}
                          />
                        </>
                      ) : manager && page === "overview" ? (
                        <>
                          {operator && <OperatorControlCenter api={api} headers={headers} summary={data.summary} manage={() => navigate("users")} />}
                          <div className="dashboard-health-panel" aria-label="Ticket health">
                            <SlaHealth summary={data.summary} />
                            <SlaHealth summary={data.summary} resolution />
                          </div>
                          <div className="metric-cards">
                            {metrics.map(([key, name, Icon, tone]) => (
                              <button
                                className={`metric-card ${tone}`}
                                key={key}
                                onClick={() => drill(key)}
                              >
                                <div>
                                  <span className="metric-icon">
                                    <Icon size={18} />
                                  </span>
                                  <ArrowUpRight size={15} />
                                </div>
                                <strong>
                                  {data.summary[key].toLocaleString()}
                                </strong>
                                <span>{name}</span>
                                <small>
                                  View tickets <ChevronRight size={12} />
                                </small>
                              </button>
                            ))}
                          </div>
                        </>
                      ) : manager && page === "tickets" ? (
                        category === null && !registerSearch.trim() ? (
                          <section className="system-selection">
                            <div className="breadcrumb">
                              <button onClick={() => navigate("overview")}>
                                Overview
                              </button>
                              <ChevronRight size={14} />
                              {metrics.find((m) => m[0] === metric)?.[1]}
                            </div>
                            <div className="section-heading">
                              <div>
                                <p className="eyebrow">TICKET REGISTER</p>
                                <h2>Choose a system</h2>
                              </div>
                            </div>
                            <div className="system-grid">
                              {["", ...categories].map((system, index) => {
                                const Icon =
                                  index === 0 ? Layers3 : icons[index - 1];
                                const count = system
                                  ? data.tickets.filter(
                                      (ticket) => ticket.category === system,
                                    ).length
                                  : data.tickets.length;
                                return (
                                  <button
                                    key={system || "all"}
                                    className="system-choice panel"
                                    onClick={() => setCategory(system)}
                                  >
                                    <span className="system-icon">
                                      <Icon size={24} />
                                    </span>
                                    <ArrowUpRight
                                      className="system-choice-arrow"
                                      size={18}
                                    />
                                    <strong>{system || "All systems"}</strong>
                                    <small>
                                      {count}{" "}
                                      {count === 1 ? "ticket" : "tickets"}
                                    </small>
                                  </button>
                                );
                              })}
                            </div>
                          </section>
                        ) : (
                          <section className="system-results">
                            <button
                              className="back-to-systems"
                              onClick={() => {
                                setCategory(null);
                                setRegisterSearch("");
                              }}
                            >
                              <ArrowLeft size={18} /> Back to systems
                            </button>
                            <div className="section-heading">
                              <div>
                                <p className="eyebrow">
                                  {metrics.find((m) => m[0] === metric)?.[1]}
                                </p>
                                <h2>{category || "All systems"}</h2>
                              </div>
                            </div>
                            <TicketList
                              tickets={data.tickets.filter(
                                (ticket) =>
                                  (!category || ticket.category === category) &&
                                  matchesTicketSearch(ticket, registerSearch),
                              )}
                              open={setSelected}
                              compact
                            />
                          </section>
                        )
                      ) : page === "tickets" ? (
                        <TicketList tickets={data.tickets} open={setSelected} />
                      ) : null}
                    </div>
                  )
                )}
              </div>
              {manager && page === "overview" && (
                <aside className="dashboard-scope-sidebar">
                  <ScopePanel
                    metadata={metadata}
                    filters={filters}
                    setFilters={setFilters}
                    hq={hq || operator}
                  />
                </aside>
              )}
            </div>
          )}
          <footer>
            <span>
              <Activity size={13} /> ENGINE DESK{" "}
              <span className="muted">/ Built for operational clarity</span>
            </span>
            <span>
              {data
                ? `Updated ${new Date(data.summary.generatedAt).toLocaleTimeString("en-MY", { hour: "2-digit", minute: "2-digit" })}`
                : "Engineering service management"}
            </span>
          </footer>
        </div>
      </main>
      {selected && (
        <TicketModal
          ticket={selected}
          manager={manager}
          hq={hq}
          canDelete={hq || operator}
          userId={session.user.id}
          metadata={metadata}
          headers={headers}
          close={() => setSelected(null)}
          changed={load}
        />
      )}
    </div>
  );
}
function Login({ onLogin }) {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      onLogin((await api.post("/api/auth/login", { email, password })).data);
    } catch (e) {
      setError(
        e.response?.data?.message || "Unable to sign in. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="login">
      <div className="login-story">
        <Brand />
        <div>
          <p className="eyebrow">CONNECTED ENGINEERING OPERATIONS</p>
          <h1>
            Keep every
            <br />
            system moving<span>.</span>
          </h1>
          <p>
            One workspace for service teams.
            <br />
            Complete clarity from site to headquarters.
          </p>
          <div className="login-orbit">
            <Activity size={70} />
            {icons.map((Icon, i) => (
              <span key={i} style={{ "--i": i }}>
                <Icon size={22} />
              </span>
            ))}
          </div>
        </div>
        <small>ENGINE DESK / SERVICE INTELLIGENCE</small>
      </div>
      <div className="login-form">
        <form onSubmit={submit}>
          <span className="login-badge">
            <ShieldCheck size={16} /> SECURE WORKSPACE
          </span>
          <h2>Welcome back.</h2>
          <p className="muted">One login for technicians, site managers, HQ, and operators.</p>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <label>
            Email address
            <input
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
            />
          </label>
          <label>
            Password
            <PasswordInput
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
            />
          </label>
          <button className="primary" disabled={busy}>
            {busy ? "Signing in…" : "Enter workspace"}
            <ArrowUpRight size={18} />
          </button>
          <p className="login-help">
            Your role connects you to the right sites and services. Contact
            your administrator for access.
          </p>
        </form>
      </div>
    </div>
  );
}
function ProfileSettings({ session, headers, back, done }) {
  const [form, setForm] = useState({
    name: session.user.name || "",
    email: session.user.email || "",
    currentPassword: "",
    newPassword: "",
  });
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const update = (key, value) =>
    setForm((current) => ({ ...current, [key]: value }));
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const payload = {
        name: form.name,
        email: form.email,
        currentPassword: form.currentPassword || undefined,
        newPassword: form.newPassword || undefined,
      };
      const { data } = await api.put("/api/auth/profile", payload, {
        headers,
      });
      done(data);
      setForm({
        name: data.user.name || "",
        email: data.user.email || "",
        currentPassword: "",
        newPassword: "",
      });
      setMessage("Your profile and credentials are updated.");
    } catch (e) {
      setError(
        e.response?.data?.message ||
          "Unable to update profile. Please check the details.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="profile-page">
      <button className="secondary profile-back" onClick={back}>
        <ChevronRight size={17} />
        Back
      </button>
      <form className="panel profile-editor" onSubmit={submit}>
        <div className="panel-heading">
          <div>
            <p className="eyebrow">ACCOUNT SETTINGS</p>
            <h2>Profile details</h2>
          </div>
          <Settings size={19} />
        </div>
        <div className="profile-summary">
          <div className="avatar">{initials(session.user.name)}</div>
          <div>
            <b>{session.user.name}</b>
            <span>{session.user.email}</span>
          </div>
          <dl>
            <div>
              <dt>Role</dt>
              <dd>{roleName(session.user.role)}</dd>
            </div>
            <div>
              <dt>Site</dt>
              <dd>{session.user.branch?.name || "All sites"}</dd>
            </div>
          </dl>
        </div>
        {message && (
          <div className="notice" role="status">
            <CheckCheck size={17} />
            {message}
          </div>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="two">
          <label>
            Display name
            <input
              required
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
              autoComplete="name"
            />
          </label>
          <label>
            Login email
            <input
              type="email"
              required
              value={form.email}
              onChange={(e) => update("email", e.target.value)}
              autoComplete="username"
            />
          </label>
        </div>
        <div className="credential-grid">
          <label>
            Current password
            <PasswordInput
              value={form.currentPassword}
              onChange={(e) => update("currentPassword", e.target.value)}
              autoComplete="current-password"
              placeholder="Required to change password"
            />
          </label>
          <label>
            New password
            <PasswordInput
              value={form.newPassword}
              onChange={(e) => update("newPassword", e.target.value)}
              autoComplete="new-password"
              minLength={6}
              placeholder="At least 6 characters"
            />
          </label>
        </div>
        <div className="form-actions">
          <button type="button" className="secondary" onClick={back}>
            Back
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "Saving…" : "Save profile"}
            <ArrowUpRight size={17} />
          </button>
        </div>
      </form>
    </div>
  );
}
function MyDashboard({ tickets, summary, open, onFilter }) {
  const active = tickets.filter(
    (t) => !["RESOLVED", "CLOSED"].includes(t.status),
  );
  const stages = ["In progress", "Resolved", "Closed"];
  const stageFor = (status) =>
    ({
      IN_PROGRESS: 0,
      WAITING: 0,
      RESOLVED: 1,
      CLOSED: 2,
    })[status] ?? 0;
  return (
    <>
      <div className="personal-metrics">
        {[
          ["total", "My tickets", Ticket],
          ["unresolved", "In progress", Clock3],
          ["resolved", "Resolved", CircleCheck],
        ].map(([key, title, Icon]) => (
          <button
            className="metric-card"
            key={key}
            onClick={() => onFilter(key)}
          >
            <div>
              <span className="metric-icon">
                <Icon size={20} />
              </span>
              <ArrowUpRight size={16} />
            </div>
            <strong>{summary[key]}</strong>
            <span>{title}</span>
            <small>
              View your requests <ChevronRight size={12} />
            </small>
          </button>
        ))}
      </div>
      {active.length > 0 && (
        <>
          <div className="section-heading">
            <div>
              <p className="eyebrow">WHAT’S HAPPENING NOW</p>
              <button
                className="section-title-button"
                onClick={() => onFilter("unresolved")}
              >
                <h2>Track your active requests</h2>
                <ArrowUpRight size={15} />
              </button>
            </div>
            <button
              className="text-button"
              onClick={() => onFilter("unresolved")}
            >
              View all <ArrowUpRight size={15} />
            </button>
          </div>
          <div className="personal-progress">
            {active.slice(0, 3).map((t) => (
              <button
                key={t.id}
                className="progress-card panel"
                onClick={() => open(t)}
              >
                <div className="progress-heading">
                  <span>
                    {t.reference} · {t.category}
                  </span>
                  <span className={`badge ${t.status.toLowerCase()}`}>
                    {label(t.status)}
                  </span>
                </div>
                <h3>{t.title}</h3>
                <p>
                  <MapPin size={12} />
                  {t.branch?.name}
                </p>
                <ol className="ticket-steps" aria-label="Resolution progress">
                  {stages.map((stage, index) => (
                    <li
                      key={stage}
                      className={index <= stageFor(t.status) ? "step-done" : ""}
                    >
                      <span>
                        {index < stageFor(t.status) ? (
                          <CheckCheck size={12} />
                        ) : (
                          index + 1
                        )}
                      </span>
                      <small>{stage}</small>
                    </li>
                  ))}
                </ol>
                <div className="progress-foot">
                  <span>
                    {t.status === "WAITING"
                      ? "Request on hold · open for details"
                      : `Resolution target: ${dateText(t.resolutionDueAt)}`}
                  </span>
                  <ArrowUpRight size={16} />
                </div>
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}
function ScopePanel({ metadata, filters, setFilters, hq }) {
  const branches = groupByRegion((metadata?.branches || []).filter(
    (branch) => !filters.zone || branch.zone === filters.zone,
  )).flatMap(([, sites]) => sites);
  return (
    <section className="panel dashboard-scope" aria-label="Operational scope">
      <div className="dashboard-scope-head">
        <div>
          <h2>Operational scope</h2>
          <p className="muted">
            Choose the regions and sites shown in the dashboard.
          </p>
        </div>
        <button
          className="reset-scope"
          onClick={() => setFilters({ ...filters, zone: "", branchId: "" })}
        >
          Reset scope
        </button>
      </div>
      <div className="dashboard-scope-grid">
        <div className="dashboard-scope-column">
          <div className="scope-label">
            <MapPin size={15} /> REGIONS
          </div>
          <div className="zone-list">
            {["", ...(metadata?.zones || [])].sort(compareNames).map((zone) => (
              <button
                key={zone}
                className={filters.zone === zone ? "active" : ""}
                aria-pressed={filters.zone === zone}
                onClick={() => setFilters({ ...filters, zone, branchId: "" })}
              >
                <span className="radio" />
                {zone === "EC" ? "East Coast (EC)" : zone || "All regions"}
                {filters.zone === zone && <CheckCheck size={15} />}
              </button>
            ))}
          </div>
        </div>
        <div className="dashboard-scope-column">
          <div className="scope-label">
            <Building2 size={15} /> SITES
          </div>
          <div className="branch-list">
            <button
              className={!filters.branchId ? "active" : ""}
              aria-pressed={!filters.branchId}
              onClick={() => setFilters({ ...filters, branchId: "" })}
            >
              {hq ? "All sites" : "Accessible sites"}
              <span>{branches.length}</span>
            </button>
            {branches.map((branch) => (
              <button
                key={branch.id}
                className={filters.branchId === branch.id ? "active" : ""}
                aria-pressed={filters.branchId === branch.id}
                onClick={() => setFilters({ ...filters, branchId: branch.id })}
              >
                <span>
                  <b>{branch.name}</b>
                  <small>{branch.zone}</small>
                </span>
                <ChevronRight size={14} />
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
function SlaHealth({ summary, resolution = false }) {
  const good = resolution ? summary?.resolved : summary?.within;
  const bad = resolution ? summary?.unresolved : summary?.missed;
  const rate = summary?.total ? Math.round((good / summary.total) * 100) : 0;
  return (
    <section className="panel sla-panel">
      <div className="panel-heading">
        <h2>{resolution ? "Resolution health" : "SLA health"}</h2>
        <ShieldCheck size={18} />
      </div>
      <div className="sla-ring" style={{ "--progress": `${rate}%` }}>
        <div>
          <strong>{summary?.total ? `${rate}%` : "—"}</strong>
          <small>{resolution ? "RESOLVED" : "WITHIN SLA"}</small>
        </div>
      </div>
      <p>
        {summary?.total
          ? `${good} of ${summary.total} tickets ${resolution ? "resolved" : "within SLA"}`
          : "No tickets in this scope"}
      </p>
      <div className="sla-key">
        <span>
          <i className="lavender-bg" /> {resolution ? "Resolved" : "Within SLA"}
        </span>
        <b>{good ?? "—"}</b>
      </div>
      <div className="sla-key">
        <span>
          <i className="rose-bg" /> {resolution ? "Unresolved" : "Missed SLA"}
        </span>
        <b>{bad ?? "—"}</b>
      </div>
      <small className="sla-explainer">
        {resolution
          ? "Resolved and closed tickets ÷ total tickets in the selected period and scope."
          : "Resolution SLA. Waiting pauses the timer; completed tickets use their resolution time."}
      </small>
    </section>
  );
}
function matchesTicketSearch(ticket, search) {
  return [ticket.reference, ticket.title, ticket.branch?.name, ticket.category]
    .join(" ").toLowerCase().includes(search.trim().toLowerCase());
}
function TicketSearch({ value, onChange }) {
  return (
    <div className="search-input">
      <Search size={16} />
      <input
        type="search"
        aria-label="Search tickets"
        placeholder="Search reference, title, site or system"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
function TicketList({ tickets, open, compact }) {
  const [search, setSearch] = useState(""),
    [status, setStatus] = useState(""),
    [priority, setPriority] = useState("");
  const shown = tickets.filter(
    (t) =>
      (!status || t.status === status) &&
      (!priority || t.priority === priority) &&
      matchesTicketSearch(t, search),
  );
  return (
    <section className="panel ticket-panel">
      {!compact && (
        <div className="register-filters">
          <TicketSearch value={search} onChange={setSearch} />
          <select
            aria-label="Status filter"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All statuses</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {label(s)}
              </option>
            ))}
          </select>
          <select
            aria-label="Priority filter"
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          >
            <option value="">All priorities</option>
            {priorities.map((s) => (
              <option key={s} value={s}>
                {label(s)}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Service request</th>
              <th>Site / system</th>
              <th>Status</th>
              <th>Priority</th>
              <th>SLA</th>
              <th>
                <span className="sr-only">Open</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => (
              <tr key={t.id} className="ticket-row" onClick={() => open(t)} style={{ cursor: "pointer" }}>
                <td>
                  <div className="ticket-link">
                    <span>
                      <i
                        className={`priority-dot ${t.priority.toLowerCase()}`}
                      />
                      <span className="reference-full">{t.reference}</span>
                    </span>
                    <b>{t.title}</b>
                  </div>
                </td>
                <td data-label="Site / system">
                  {t.branch?.name}
                  <small>{t.category}</small>
                </td>
                <td data-label="Status">
                  <span className={`status-badge ${t.status.toLowerCase()}`}>
                    {label(t.status)}
                  </span>
                </td>
                <td data-label="Priority">
                  <span className={`severity-badge ${t.priority.toLowerCase()}`}>
                    <i className={`priority-dot ${t.priority.toLowerCase()}`} />
                    {label(t.priority)}
                  </span>
                </td>
                <td data-label="SLA">
                  <span className={`sla-badge ${t.slaMissed ? "sla-missed" : "sla-within"}`}>
                    {t.slaMissed
                      ? "Missed SLA"
                      : ["RESOLVED", "CLOSED"].includes(t.status)
                        ? "Met SLA"
                        : "Within SLA"}
                  </span>
                </td>
                <td>
                  <ArrowUpRight size={16} className="row-arrow" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!shown.length && (
        <div className="empty">
          <Ticket size={30} />
          <h3>No tickets found</h3>
          <p>Try a different period, scope or filter.</p>
        </div>
      )}
      {!compact && (
        <div className="table-footer">
          {shown.length} service requests · Showing all matching tickets
        </div>
      )}
    </section>
  );
}
function TicketForm({ metadata, user, headers, done, cancel }) {
  const own = metadata?.branches.find((b) => b.id === user.branchId);
  const locked = user.role === "STAFF" && metadata?.submissionBranches?.length === 1;
  const [form, setForm] = useState({
    title: "",
    description: "",
    category: "HVAC",
    priority: "MEDIUM",
    zone: null,
    branchId: user.branchId || "",
    escalationTarget: "",
  });
  const [files, setFiles] = useState([]);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const effectiveZone = form.zone ?? own?.zone ?? "";
  const field = (key) => ({
    value: form[key],
    onChange: (e) => setForm({ ...form, [key]: e.target.value }),
  });
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("title", form.title);
      fd.append("description", form.description);
      fd.append("category", form.category);
      fd.append("priority", form.priority);
      fd.append("zone", effectiveZone);
      fd.append("branchId", form.branchId);
      if (form.escalationTarget) fd.append("escalationTarget", form.escalationTarget);
      files.forEach((f) => fd.append("attachments", f));
      const { data } = await api.post(
        "/api/tickets",
        fd,
        { headers: { ...headers, "Content-Type": "multipart/form-data" } },
      );
      done(
        `${data.reference} created for ${data.branch.name}.`,
        data,
      );
    } catch (e) {
      setError(e.response?.data?.message || "Unable to submit. Please retry.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="form-layout page-enter">
      <form className="panel ticket-form" onSubmit={submit}>
        <div className="panel-heading">
          <div>
            <p className="eyebrow">NEW SERVICE REQUEST</p>
            <h2>Let’s get it resolved.</h2>
          </div>
          <Ticket size={26} />
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {locked && !own && (
          <div className="error">
            Your account needs an assigned site. Contact your manager.
          </div>
        )}
        <label>
          Ticket title
          <input
            required
            maxLength={180}
            placeholder="e.g. Air handling unit not cooling on Level 2"
            {...field("title")}
          />
        </label>
        <div className="two">
          <label>
            Service category
            <select aria-label="Service category" {...field("category")}>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            Priority
            <select aria-label="Priority" {...field("priority")} style={{ borderLeft: `4px solid var(--severity-${form.priority.toLowerCase()})` }}>
              {priorities.map((p) => (
                <option key={p} value={p}>
                  {label(p)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="two">
          <label>
            Region
            <select
              required
              aria-label="Region"
              disabled={locked}
              value={effectiveZone}
              onChange={(e) =>
                setForm({ ...form, zone: e.target.value, branchId: "" })
              }
            >
              <option value="" disabled>
                Select region
              </option>
              {[...(metadata?.zones || [])].sort(compareNames).map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </label>
          <label>
            Site
            <select
              aria-label="Site"
              disabled={locked}
              required
              {...field("branchId")}
            >
              <option value="" disabled>
                Select site
              </option>
              {[...(metadata?.submissionBranches || [])]
                .filter((b) => b.zone === effectiveZone)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <label>
          Escalation
          <select {...field("escalationTarget")}>
            <option value="">No escalation</option>
            <option value="HQ">HQ</option>
            <option value="SITE_MANAGER">Site manager</option>
          </select>
        </label>
        <label>
          Issue details
          <textarea
            required
            maxLength={10000}
            placeholder="Include the exact location, what happened, operational impact and any immediate action taken."
            {...field("description")}
          />
        </label>
        <label className="file-upload-label">
          <Paperclip size={16} /> Attach files (images, PDF, documents — max 5)
          <input
            type="file"
            multiple
            accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv"
            onChange={(e) => setFiles([...e.target.files].slice(0, 5))}
          />
        </label>
        {files.length > 0 && (
          <div className="file-preview-list">
            {files.map((f, i) => (
              <div key={i} className="file-preview-item">
                {f.type.startsWith("image/") ? <Image size={16} /> : <FileText size={16} />}
                <span>{f.name}</span>
                <button type="button" className="icon-button" onClick={() => setFiles(files.filter((_, j) => j !== i))}><X size={14} /></button>
              </div>
            ))}
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="secondary" onClick={cancel}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={busy || !metadata || (locked && !own)}
          >
            {busy ? "Submitting…" : "Submit service ticket"}
            <ArrowUpRight size={17} />
          </button>
        </div>
      </form>
      <section className="panel form-guide">
        <span className="metric-icon lavender">
          <Clock3 size={23} />
        </span>
        <h2>A clear path to resolution.</h2>
        <p className="muted">
          Your priority sets the response and resolution targets from the moment
          you submit.
        </p>
        {[
          ["Critical", "1 hour", "4 hours", "var(--severity-critical)"],
          ["High", "4 hours", "12 hours", "var(--severity-high)"],
          ["Medium", "8 hours", "24 hours", "var(--severity-medium)"],
          ["Low", "24 hours", "72 hours", "var(--severity-low)"],
        ].map(([p, a, r, color]) => (
          <div key={p} className="sla-guide">
            <b style={{ color, display: "flex", alignItems: "center", gap: 8 }}>
              <i className={`priority-dot ${p.toLowerCase()}`} />
              {p}
            </b>
            <span>
              Response <strong>{a}</strong>
            </span>
            <span>
              Resolution <strong>{r}</strong>
            </span>
          </div>
        ))}
        <p className="muted">
          <ShieldCheck size={14} /> Requests are visible to you, the destination
          site’s managers and HQ.
        </p>
      </section>
    </div>
  );
}
function TicketModal({ ticket, manager, hq, canDelete, userId, metadata, headers, close, changed }) {
  const [current, setCurrent] = useState(ticket),
    [status, setStatus] = useState(ticket.status),
    [assignment, setAssignment] = useState(ticket.assigneeId || ""),
    [branch, setBranch] = useState(ticket.branchId),
    [priority, setPriority] = useState(ticket.priority),
    [comment, setComment] = useState(""),
    [commentFiles, setCommentFiles] = useState([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const dialog = useRef(null);
  const syncedVersion = useRef(ticket.updatedAt);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const technicians = metadata?.assignees?.filter((user) => user.role === "STAFF") || [];
  const technicianGroups = groupAccountsByRegion(technicians);
  const assignmentChanges = {
    ...(assignment !== (current.assigneeId || "") && { assigneeId: assignment }),
    ...(priority !== current.priority && { priority }),
    ...(branch !== current.branchId && { branchId: branch }),
  };
  useEffect(() => {
    // Synchronise the open detail view with freshly polled server data.
    // eslint-disable-next-line react/set-state-in-effect
    setCurrent(ticket);
    // Polling returns the same ticket every 15 seconds. Only reset the form when
    // the ticket really changed, so unsaved selections are not wiped mid-edit.
    if (syncedVersion.current === ticket.updatedAt) return;
    syncedVersion.current = ticket.updatedAt;
    setStatus(ticket.status);
    setAssignment(ticket.assigneeId || "");
    setBranch(ticket.branchId);
    setPriority(ticket.priority);
  }, [ticket]);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  const save = async (type) => {
    setBusy(true);
    setError("");
    try {
      if (type !== "comment") {
        const changes = {
          status: { status },
          assignment: assignmentChanges,
          escalate: { escalateToHq: true },
          "escalate-manager": { escalateToManager: true },
        };
        const { data } = await api.patch(`/api/tickets/${current.id}`, changes[type], { headers });
        setCurrent(data);
        syncedVersion.current = data.updatedAt;
        setStatus(data.status);
        setAssignment(data.assigneeId || "");
        setBranch(data.branchId);
        setPriority(data.priority);
      } else {
        const fd = new FormData();
        fd.append("message", comment);
        fd.append("internal", "false");
        commentFiles.forEach((f) => fd.append("attachments", f));
        const { data } = await api.post(
          `/api/tickets/${current.id}/comments`,
          fd,
          { headers: { ...headers, "Content-Type": "multipart/form-data" } },
        );
        setCurrent((t) => ({ ...t, comments: [...t.comments, data] }));
        setComment("");
        setCommentFiles([]);
      }
      changed();
    } catch (e) {
      setError(e.response?.data?.message || "Unable to save changes");
    } finally {
      setBusy(false);
    }
  };
  const deleteTicket = async () => {
    if (!canDelete || deleteConfirmation !== "DELETE TICKET") return;
    setBusy(true);
    setError("");
    try {
      await api.delete(`/api/tickets/${current.id}`, {
        headers, data: { confirmation: "DELETE TICKET" },
      });
      close();
      await changed();
    } catch (e) {
      setError(e.response?.data?.message || "Unable to delete ticket");
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="ticket-dialog"
      aria-labelledby="ticket-title"
      onCancel={close}
      onClick={(event) => {
        if (event.target !== dialog.current) return;
        const box = dialog.current.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
      }}
    >
      <button
        className="dialog-close icon-button"
        aria-label="Close ticket"
        onClick={close}
      >
        <X size={22} />
      </button>
      <div className="ticket-header-ref">
        <span className="ticket-ref-code">{current.reference}</span>
        <span className="ticket-ref-cat">{current.category}</span>
      </div>
      <h2 id="ticket-title">{current.title}</h2>
      <div className="tags">
        <span className={`badge ${current.status.toLowerCase()}`}>
          {label(current.status)}
        </span>
        <span className={`severity-badge ${current.priority.toLowerCase()}`}>
          <i className={`priority-dot ${current.priority.toLowerCase()}`} />
          {label(current.priority)} priority
        </span>
        {current.escalatedAt && (
          <span className="escalation-badge to-hq">
            <AlertTriangle size={14} /> Escalated
          </span>
        )}
      </div>
      <div className="ticket-facts">
        <div>
          Site<b>{current.branch?.name}</b>
        </div>
        <div>
          Raised by<b>{current.requester?.name || "Deleted user"}</b>
        </div>
        <div>
          Assigned to<b>{current.assignee ? `${current.assignee.name}${current.assignee.role === "HQ_ADMIN" ? " (HQ)" : ""}` : "Unassigned"}</b>
        </div>
        {current.resolvedAt && (
          <div>
            Resolved by<b>{current.assignee?.name || current.requester?.name || "—"}</b>
          </div>
        )}
        <div>
          Created<b>{dateText(current.createdAt)}</b>
        </div>
        <div>
          Resolution target<b>{dateText(current.resolutionDueAt)}</b>
        </div>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {(manager || ((!current.assigneeId || current.assigneeId === userId) && !["RESOLVED", "CLOSED"].includes(current.status))) && (
        <form
          className="workflow-form"
          onSubmit={(e) => {
            e.preventDefault();
            save("status");
          }}
        >
          <label>
            Update workflow
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              {statuses
                .filter((s) => manager || s !== "CLOSED")
                .map((s) => (
                  <option key={s} value={s}>
                    {label(s)}
                  </option>
                ))}
            </select>
          </label>
          <button
            className="primary"
            disabled={busy || status === current.status}
          >
            Save status
          </button>
        </form>
      )}
      {!manager && !["RESOLVED", "CLOSED"].includes(current.status) && (
        <div className="staff-actions" style={{ marginBottom: 16 }}>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => save("escalate-manager")}
          >
            <AlertTriangle size={16} /> Escalate to manager
          </button>
          {(!current.assigneeId || current.assigneeId === userId) &&
            (current.requesterId === userId || current.assigneeId === userId) && <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => save("escalate")}
          >
            <AlertTriangle size={16} /> Escalate to HQ
          </button>}
        </div>
      )}
      {current.waitingSince && (
        <p className="notice">
          SLA paused since {dateText(current.waitingSince)}.
        </p>
      )}
      {manager && (
        <form
          className="assignment-form"
          onSubmit={(e) => {
            e.preventDefault();
            save("assignment");
          }}
        >
          <div className="two">
            <label>
              Region / site
              <select
                value={branch}
                onChange={(e) => {
                  setBranch(e.target.value);
                  setAssignment("");
                }}
              >
                {groupByRegion(metadata?.branches || []).map(([region, sites]) => (
                  <optgroup key={region} label={region}>
                    {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
                  </optgroup>
                ))}
              </select>
            </label>
            <label>
              Criticality
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                {priorities.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Assign technician
            <select
              value={assignment}
              onChange={(e) => setAssignment(e.target.value)}
            >
              <option value="">Unassigned</option>
              {current.assigneeId && !technicians.some((user) => user.id === current.assigneeId) &&
                <option value={current.assigneeId}>Keep current assignment</option>}
              {technicianGroups.map(([region, accounts]) => (
                <optgroup key={region} label={region}>
                  {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <div className="staff-actions">
            <button className="primary" disabled={busy || !Object.keys(assignmentChanges).length}>
              Save assignment
            </button>
            {hq && current.assignee?.role === "HQ_ADMIN" ? (
              <button type="button" className="secondary" disabled={busy || ["RESOLVED", "CLOSED"].includes(current.status)} onClick={() => save("escalate-manager")}>
                Assign back to site manager
              </button>
            ) : (
              <button type="button" className="secondary" disabled={busy || current.assignee?.role === "HQ_ADMIN"} onClick={() => save("escalate")}>
                Assign to HQ
              </button>
            )}
          </div>
        </form>
      )}
      {canDelete && (
        <section className="ticket-delete-area" aria-label="Ticket deletion">
          {!deleting ? (
            <button type="button" className="danger-button" disabled={busy}
              onClick={() => setDeleting(true)}>Delete ticket</button>
          ) : (
            <div className="panel">
              <p><strong>Delete {current.reference}?</strong> The active ticket and comments
                will be removed. A complete snapshot and the deleting account
                will remain in the deletion history.</p>
              <label>Type DELETE TICKET to confirm
                <input autoComplete="off" value={deleteConfirmation}
                  onChange={(event) => setDeleteConfirmation(event.target.value)} />
              </label>
              <div className="staff-actions">
                <button type="button" className="secondary" disabled={busy}
                  onClick={() => { setDeleting(false); setDeleteConfirmation(""); }}>Cancel</button>
                <button type="button" className="danger-button" disabled={busy || deleteConfirmation !== "DELETE TICKET"}
                  onClick={deleteTicket}>{busy ? "Deleting…" : "Delete and archive history"}</button>
              </div>
            </div>
          )}
        </section>
      )}
      {current.attachments?.length > 0 && (
        <>
          <h3>Attachments</h3>
          <AttachmentList attachments={current.attachments} />
        </>
      )}
      <h3>Activity & updates</h3>
      <div className="comments">
        {/* What the requester wrote on the creation page opens the conversation. */}
        <article>
          <div>
            <b>{current.requester?.name || "Deleted user"}</b>
            <small>{dateText(current.createdAt)}</small>
          </div>
          <p>{current.description}</p>
        </article>
        {current.comments.map((c) => (
          <article key={c.id}>
            <div>
              <b>{c.author?.name || "Deleted user"}</b>
              <small>
                {dateText(c.createdAt)}
                {c.internal && " · Internal note"}
              </small>
            </div>
            <p>{c.message}</p>
            <AttachmentList attachments={c.attachments} />
          </article>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save("comment");
        }}
      >
        <label>
          Add an update
          <textarea
            required
            maxLength={5000}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Share progress or add context…"
          />
        </label>
        <label className="file-upload-label">
          <Paperclip size={16} /> Attach files
          <input
            type="file"
            multiple
            accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv"
            onChange={(e) => setCommentFiles([...e.target.files].slice(0, 5))}
          />
        </label>
        {commentFiles.length > 0 && (
          <div className="file-preview-list">
            {commentFiles.map((f, i) => (
              <div key={i} className="file-preview-item">
                {f.type.startsWith("image/") ? <Image size={16} /> : <FileText size={16} />}
                <span>{f.name}</span>
                <button type="button" className="icon-button" onClick={() => setCommentFiles(commentFiles.filter((_, j) => j !== i))}><X size={14} /></button>
              </div>
            ))}
          </div>
        )}
        <div className="form-actions">
          <button className="primary" disabled={busy || !comment.trim()}>
            Post update <ArrowUpRight size={15} />
          </button>
        </div>
      </form>
    </dialog>
  );
}
