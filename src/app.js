import { createClient } from "@supabase/supabase-js";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { Geolocation } from "@capacitor/geolocation";

const $ = id => document.getElementById(id);
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
const tabIdStorageKey = "community-recycle-tab-id";
const tabIdChannelName = "community-recycle-tab-id-check";

function createTabId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function resolveTabId() {
  let tabId = window.opener ? null : window.sessionStorage.getItem(tabIdStorageKey);
  if (!tabId) {
    tabId = createTabId();
    window.sessionStorage.setItem(tabIdStorageKey, tabId);
  }

  if (!globalThis.BroadcastChannel) return tabId;

  const channel = new BroadcastChannel(tabIdChannelName);
  let collision = false;
  channel.addEventListener("message", event => {
    if (event.data?.type === "hello" && event.data.tabId === tabId) {
      channel.postMessage({ type: "present", tabId });
    } else if (event.data?.type === "present" && event.data.tabId === tabId) {
      collision = true;
    }
  });
  channel.postMessage({ type: "hello", tabId });
  await new Promise(resolve => setTimeout(resolve, 120));
  channel.close();

  if (collision) {
    tabId = createTabId();
    window.sessionStorage.setItem(tabIdStorageKey, tabId);
  }
  return tabId;
}

const tabId = await resolveTabId();
const tabAuthStorage = {
  getItem(key) {
    return window.sessionStorage.getItem(key);
  },
  setItem(key, value) {
    window.sessionStorage.setItem(key, value);
  },
  removeItem(key) {
    window.sessionStorage.removeItem(key);
  }
};
const supabase = supabaseUrl && supabaseKey
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        storage: tabAuthStorage,
        storageKey: `community-recycle-${tabId}-auth-token`,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    })
  : null;
const edgeFunctionBase = "/functions/v1/community-recycle/";
const hostedOnEdgeFunction = window.location.pathname.startsWith("/functions/v1/community-recycle");
const hostedRedirectUrl = new URL("./", window.location.href).href;
const authRedirectUrl = Capacitor.isNativePlatform()
  ? "com.bedside.recyclinghub://auth/callback"
  : hostedOnEdgeFunction
    ? `${window.location.origin}${edgeFunctionBase}`
    : hostedRedirectUrl;
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;"
})[character]);

const state = {
  user: null,
  role: null,
  prices: {},
  activePickups: [],
  currentPickup: null,
  history: [],
  notifications: [],
  chat: [],
  userLocation: null
};

const viewsMeta = {
  dashboard: ["Dashboard", "Your live recycling activity."],
  pickup: ["Pickup Flow", "Book or manage a recycling pickup."],
  pricing: ["Price Board", "Current material rates per kilogram."],
  mapView: ["User Location", "Location shared for the selected pickup."],
  notifications: ["Notifications", "Updates for your account and pickups."],
  chat: ["Messages", "Private messages for the selected pickup."],
  history: ["Recycler History", "Completed and cancelled pickup records."]
};

const pickupDateInput = $("pickupDate");
const today = new Date();
pickupDateInput.min = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

let authMode = "signin";
let signUpAccountType = "user";
let pendingLoginRole = null;
let authRequestInProgress = false;
let installPrompt = null;
let realtimeChannel = null;
let refreshTimer = null;
let loadingUserId = null;
let selectedPickupId = null;
let map;
let mapMarker;

let currentTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
document.documentElement.setAttribute("data-theme", currentTheme);
document.querySelector('meta[name="theme-color"]').content = currentTheme === "dark" ? "#141513" : "#056c67";
$("themeToggle").textContent = currentTheme === "dark" ? "☀️" : "🌙";

function showBox(id, message) {
  const element = $(id);
  element.textContent = message;
  element.classList.add("show");
}

function hideBox(id) {
  const element = $(id);
  element.textContent = "";
  element.classList.remove("show");
}

function showError(error, target = "appError") {
  const message = error?.message || "Something went wrong. Please try again.";
  showBox(target, message);
  console.error(message, error);
}

function setAuthMode(mode) {
  authMode = mode;
  const isSignUp = mode === "signup";
  const isPasswordReset = mode === "reset";
  const isRecyclerSignIn = mode === "recycler";
  const isRecyclerApplication = isSignUp && signUpAccountType === "recycler";
  $("authModeSwitch").classList.toggle("hidden", isPasswordReset);
  $("loginEmailField").classList.toggle("hidden", isPasswordReset);
  $("loginHeading").textContent = isSignUp
    ? isRecyclerApplication ? "Create recycler account" : "Create account"
    : isRecyclerSignIn ? "Recycler login" : isPasswordReset ? "Reset password" : "User login";
  $("signInModeBtn").classList.toggle("active", !isSignUp && !isPasswordReset && !isRecyclerSignIn);
  $("recyclerSignInModeBtn").classList.toggle("active", isRecyclerSignIn);
  $("signUpModeBtn").classList.toggle("active", isSignUp);
  $("accountTypeField").classList.toggle("hidden", !isSignUp);
  $("createUserAccountBtn").classList.toggle("active", signUpAccountType === "user");
  $("createRecyclerAccountBtn").classList.toggle("active", signUpAccountType === "recycler");
  $("createUserAccountBtn").setAttribute("aria-pressed", String(signUpAccountType === "user"));
  $("createRecyclerAccountBtn").setAttribute("aria-pressed", String(signUpAccountType === "recycler"));
  $("signUpNameField").classList.toggle("hidden", !isSignUp);
  $("signUpPhoneField").classList.toggle("hidden", !isSignUp);
  $("recyclerOrganizationField").classList.toggle("hidden", !isRecyclerApplication);
  $("recyclerBusinessTypeField").classList.toggle("hidden", !isRecyclerApplication);
  $("recyclerServiceAreaField").classList.toggle("hidden", !isRecyclerApplication);
  $("loginName").required = isSignUp;
  $("loginPhone").required = isSignUp;
  $("recyclerOrganization").required = isRecyclerApplication;
  $("recyclerBusinessType").required = isRecyclerApplication;
  $("recyclerServiceArea").required = isRecyclerApplication;
  $("loginEmail").required = !isPasswordReset;
  $("loginPassword").autocomplete = isSignUp ? "new-password" : "current-password";
  $("authSubmitBtn").textContent = isSignUp
    ? isRecyclerApplication ? "Create recycler account" : "Create user account"
    : isPasswordReset ? "Update password" : "Sign in";
  $("authModeHint").textContent = isPasswordReset
    ? "Choose a new password for your account."
    : isSignUp
    ? isRecyclerApplication
      ? "Create a recycler account and start using recycler tools immediately."
      : "Create a user account with your email and password."
    : isRecyclerSignIn
      ? "Sign in with a recycler account."
      : "Sign in to your user account.";
  $("authAccountNote").textContent = isSignUp && isRecyclerApplication
    ? "Recycler accounts receive recycler access immediately."
    : "Recycler accounts receive recycler access immediately. Install from your browser’s menu.";
  $("forgotPasswordBtn").classList.toggle("hidden", isSignUp || isPasswordReset);
  $("loginPassword").placeholder = isPasswordReset || isSignUp ? "At least 8 characters" : "Your password";
  hideBox("loginError");
  hideBox("loginSuccess");
}

function setSignupAccountType(accountType) {
  if (!["user", "recycler"].includes(accountType)) return;
  signUpAccountType = accountType;
  if (authMode === "signup") setAuthMode("signup");
}

function normalizePickup(row) {
  const owner = row.owner || {};
  return {
    ...row,
    type: row.waste_type,
    date: row.pickup_date,
    ownerName: owner.display_name || (row.owner_id === state.user.id ? state.user.name : "User"),
    ownerPhone: owner.phone || (row.owner_id === state.user.id ? state.user.phone : "Private"),
    handledBy: row.recycler_id === state.user.id ? state.user.name : row.recycler_id ? "Recycler" : ""
  };
}

function displayStatus(status) {
  return status ? status[0].toUpperCase() + status.slice(1) : "No booking";
}

function getRate(type) {
  const rate = state.prices[type];
  return Number.isFinite(rate) ? rate : null;
}

function getPickupValue(pickup) {
  const rate = pickup ? getRate(pickup.type) : null;
  return rate === null ? null : Math.round(rate * Number(pickup.weight));
}

function renderPrices() {
  $("pricePlastic").value = state.prices.plastic ?? "";
  $("pricePaper").value = state.prices.paper ?? "";
  $("priceMetal").value = state.prices.metal ?? "";
  $("priceGlass").value = state.prices.glass ?? "";
  $("priceEwaste").value = state.prices.ewaste ?? "";
}

function applyRoleUI() {
  const isRecycler = state.role === "recycler";
  document.querySelectorAll(".recycler-only").forEach(element => element.classList.toggle("hidden", !isRecycler));
  document.querySelectorAll(".user-only").forEach(element => element.classList.toggle("hidden", isRecycler));
  $("roleLabel").textContent = isRecycler ? "Recycler dashboard" : "User dashboard";
  $("rolePill").textContent = isRecycler ? "Recycler Portal" : "User Portal";
  $("welcomeName").textContent = `Welcome, ${state.user.name}`;
  $("welcomeMeta").textContent = isRecycler
    ? "Handle pickup requests, rates, and customer updates."
    : "Book pickups and follow their status.";
  ["pricePlastic", "pricePaper", "priceMetal", "priceGlass", "priceEwaste"].forEach(id => {
    $(id).readOnly = !isRecycler;
  });
}

function navigateTo(view) {
  if (state.role !== "recycler" && view === "history") view = "dashboard";
  if (!viewsMeta[view]) view = "dashboard";

  document.querySelectorAll(".view").forEach(element => element.classList.remove("active"));
  document.getElementById(`view-${view}`)?.classList.add("active");
  document.querySelectorAll(".nav-btn, .mobile-nav button").forEach(button => {
    button.classList.toggle("active", button.dataset.view === view);
  });
  $("pageTitle").textContent = viewsMeta[view][0];
  $("pageSubtitle").textContent = viewsMeta[view][1];
  if (view === "mapView") setTimeout(() => map?.invalidateSize(), 200);
}

function renderDashboard() {
  const isRecycler = state.role === "recycler";
  const pickup = state.currentPickup;
  const status = displayStatus(pickup?.status);
  const totalPickups = state.history.length + (isRecycler ? state.activePickups.length : 0);
  const completedPickups = state.history.filter(item => item.status === "completed").length;
  const estimatedValue = getPickupValue(pickup);
  const estimatedValueText = estimatedValue === null ? "Rate not set" : `₹${estimatedValue}`;
  const locationText = state.userLocation ? "Shared" : "Not shared";

  $("overviewSubtitle").textContent = isRecycler
    ? "Active requests and recycler workflow."
    : "Your booking, estimated value, and request status.";
  $("quickSummarySubtitle").textContent = isRecycler
    ? "Live counts across the recycler queue."
    : "Your pickup and location summary.";

  if (isRecycler) {
    $("dashboardStats").innerHTML = `
      <article class="stat-card card"><h3>Active requests</h3><div class="stat-value">${state.activePickups.length}</div><p class="small muted">Pending or accepted pickups.</p></article>
      <article class="stat-card card"><h3>Completed pickups</h3><div class="stat-value">${completedPickups}</div><p class="small muted">Successfully completed requests.</p></article>
      <article class="stat-card card"><h3>Current owner</h3><div class="stat-value">${escapeHTML(pickup?.ownerName || "—")}</div><p class="small muted">Selected pickup owner.</p></article>
      <article class="stat-card card"><h3>History records</h3><div class="stat-value">${state.history.length}</div><p class="small muted">Completed or cancelled requests.</p></article>
    `;
    $("dashboardQuickCards").innerHTML = `
      <div class="kpi-mini">Pending <strong>${state.activePickups.filter(item => item.status === "pending").length}</strong></div>
      <div class="kpi-mini">Accepted <strong>${state.activePickups.filter(item => item.status === "accepted").length}</strong></div>
      <div class="kpi-mini">Price board <strong>Live</strong></div>
    `;
  } else {
    $("dashboardStats").innerHTML = `
      <article class="stat-card card"><h3>Current status</h3><div class="stat-value">${escapeHTML(status)}</div><p class="small muted">${pickup ? "Your active request." : "Create a pickup to get started."}</p></article>
      <article class="stat-card card"><h3>Estimated value</h3><div class="stat-value">${estimatedValueText}</div><p class="small muted">Based on the recycler's listed material rate.</p></article>
      <article class="stat-card card"><h3>Location</h3><div class="stat-value">${locationText}</div><p class="small muted">Shared for recycler pickup tracking.</p></article>
      <article class="stat-card card"><h3>Your records</h3><div class="stat-value">${totalPickups}</div><p class="small muted">Active and past requests.</p></article>
    `;
    $("dashboardQuickCards").innerHTML = `
      <div class="kpi-mini">Active request <strong>${pickup ? "1" : "0"}</strong></div>
      <div class="kpi-mini">Current estimate <strong>${estimatedValueText}</strong></div>
      <div class="kpi-mini">Location shared <strong>${state.userLocation ? "Yes" : "No"}</strong></div>
    `;
  }

  if (!pickup) {
    $("latestPickupCard").innerHTML = `<p class="muted">${isRecycler ? "Select an active request from Pickup Flow." : "No active pickup yet."}</p>`;
    $("statusBadge").className = "status-badge status-pending";
    $("statusBadge").textContent = "No active booking";
    return;
  }

  const badgeClass = pickup.status === "pending"
    ? "status-pending"
    : pickup.status === "accepted" ? "status-accepted" : "status-completed";
  $("latestPickupCard").innerHTML = `
    <h4>${escapeHTML(pickup.type).toUpperCase()} pickup</h4>
    <p class="small muted">Owner: ${escapeHTML(pickup.ownerName)} (${escapeHTML(pickup.ownerPhone)})</p>
    <p class="small muted">Weight: ${escapeHTML(pickup.weight)} kg</p>
    <p class="small muted">Pickup date: ${escapeHTML(pickup.date)}</p>
    <p class="small muted">Address: ${escapeHTML(pickup.address)}</p>
    <p class="small muted">Estimated value: ${estimatedValueText}</p>
  `;
  $("statusBadge").className = `status-badge ${badgeClass}`;
  $("statusBadge").textContent = displayStatus(pickup.status);
}

function renderPickupControl() {
  const control = $("pickupControlBox");
  if (!state.activePickups.length) {
    control.innerHTML = `<p class="muted">No active pickup requests.</p>`;
    $("acceptPickupBtn").disabled = true;
    $("completePickupBtn").disabled = true;
    $("clearActivePickupBtn").disabled = true;
    return;
  }

  const options = state.activePickups.map(item => `
    <option value="${escapeHTML(item.id)}" ${item.id === state.currentPickup?.id ? "selected" : ""}>
      ${escapeHTML(item.ownerName)} · ${escapeHTML(item.type)} · ${escapeHTML(displayStatus(item.status))}
    </option>
  `).join("");
  const pickup = state.currentPickup;
  control.innerHTML = `
    <div class="field"><label for="activePickupSelect">Active requests</label><select id="activePickupSelect">${options}</select></div>
    <h4>${escapeHTML(pickup.type).toUpperCase()} | ${escapeHTML(pickup.weight)} kg</h4>
    <p class="small muted">Owner: ${escapeHTML(pickup.ownerName)} (${escapeHTML(pickup.ownerPhone)})</p>
    <p class="small muted">Status: ${escapeHTML(displayStatus(pickup.status))}</p>
    <p class="small muted">Date: ${escapeHTML(pickup.date)}</p>
    <p class="small muted">Address: ${escapeHTML(pickup.address)}</p>
    <p class="small muted">Notes: ${escapeHTML(pickup.notes || "None")}</p>
    <p class="small muted">Estimated value: ${getPickupValue(pickup) === null ? "Rate not set" : `₹${getPickupValue(pickup)}`}</p>
  `;
  $("activePickupSelect").addEventListener("change", async event => {
    selectedPickupId = event.target.value;
    state.currentPickup = state.activePickups.find(item => item.id === selectedPickupId) || null;
    try {
      await loadPickupContext();
      renderAll();
    } catch (error) {
      showError(error);
    }
  });
  $("acceptPickupBtn").disabled = pickup.status !== "pending";
  $("completePickupBtn").disabled = pickup.status !== "accepted";
  $("clearActivePickupBtn").disabled = false;
}

function renderNotifications() {
  $("notifList").innerHTML = state.notifications.length
    ? state.notifications.map(item => `
      <div class="notif-item">
        <h4>${escapeHTML(item.title)}</h4>
        <p class="small muted">${escapeHTML(item.body)}</p>
        <p class="tiny muted">${escapeHTML(new Date(item.created_at).toLocaleString())}</p>
      </div>
    `).join("")
    : `<div class="notif-item"><p class="muted">No unread notifications.</p></div>`;
}

function renderChat() {
  $("chatList").innerHTML = state.chat.length
    ? state.chat.map(message => `
      <div class="chat-item">
        <h4>${message.sender_id === state.user.id ? "You" : state.role === "recycler" ? "Pickup owner" : "Recycling team"}</h4>
        <p class="small muted">${escapeHTML(message.body)}</p>
        <p class="tiny muted">${escapeHTML(new Date(message.created_at).toLocaleString())}</p>
      </div>
    `).join("")
    : `<div class="chat-item"><p class="muted">No messages for this pickup yet.</p></div>`;
  $("chatInput").disabled = !state.currentPickup;
  $("sendChatBtn").disabled = !state.currentPickup;
}

function renderHistory() {
  $("historyList").innerHTML = state.history.length
    ? state.history.map(item => `
      <div class="history-item">
        <h4>${escapeHTML(item.type).toUpperCase()} — ${escapeHTML(displayStatus(item.status))}</h4>
        <p class="small muted">Owner: ${escapeHTML(item.ownerName)} (${escapeHTML(item.ownerPhone)})</p>
        <p class="small muted">Weight: ${escapeHTML(item.weight)} kg</p>
        <p class="small muted">Address: ${escapeHTML(item.address || "N/A")}</p>
        <p class="small muted">Handled by: ${escapeHTML(item.handledBy || "N/A")}</p>
        <p class="small muted">Value: ${getPickupValue(item) === null ? "Rate not set" : `₹${getPickupValue(item)}`}</p>
      </div>
    `).join("")
    : `<div class="history-item"><p class="muted">No pickup history yet.</p></div>`;
}

function renderAll() {
  renderDashboard();
  renderPickupControl();
  renderPrices();
  renderNotifications();
  renderChat();
  renderHistory();
  renderMapLocation();
}

async function loadPickupContext() {
  const pickup = state.currentPickup;
  if (!pickup || !supabase) {
    state.chat = [];
    state.userLocation = null;
    return;
  }

  const locationOwnerId = state.role === "recycler" ? pickup.owner_id : state.user.id;
  const [messagesResult, locationResult] = await Promise.all([
    supabase.from("messages").select("id, sender_id, body, created_at")
      .eq("pickup_id", pickup.id).order("created_at", { ascending: true }),
    supabase.from("user_locations").select("owner_id, latitude, longitude, updated_at")
      .eq("owner_id", locationOwnerId).maybeSingle()
  ]);
  if (messagesResult.error) throw messagesResult.error;
  if (locationResult.error) throw locationResult.error;
  state.chat = messagesResult.data || [];
  state.userLocation = locationResult.data
    ? {
        ...locationResult.data,
        ownerName: state.role === "user" ? state.user.name : pickup.ownerName
      }
    : null;
}

async function refreshData() {
  if (!supabase || !state.user) return;
  hideBox("appError");
  const activeQuery = supabase.from("pickups")
    .select("*, owner:profiles!pickups_owner_id_fkey(display_name, phone)")
    .in("status", ["pending", "accepted"])
    .order("created_at", { ascending: false });
  if (state.role === "user") activeQuery.eq("owner_id", state.user.id).limit(1);

  const historyQuery = supabase.from("pickups")
    .select("*, owner:profiles!pickups_owner_id_fkey(display_name, phone)")
    .in("status", ["completed", "cancelled"])
    .order("created_at", { ascending: false })
    .limit(100);
  if (state.role === "user") historyQuery.eq("owner_id", state.user.id);

  const [activeResult, historyResult, pricesResult, notificationsResult] = await Promise.all([
    activeQuery,
    historyQuery,
    supabase.from("material_prices").select("material, rate_per_kg"),
    supabase.from("notifications").select("id, pickup_id, title, body, created_at")
      .is("read_at", null).order("created_at", { ascending: false }).limit(50)
  ]);
  for (const result of [activeResult, historyResult, pricesResult, notificationsResult]) {
    if (result.error) throw result.error;
  }

  state.activePickups = (activeResult.data || []).map(normalizePickup);
  state.history = (historyResult.data || []).map(normalizePickup);
  state.prices = {};
  for (const price of pricesResult.data || []) state.prices[price.material] = Number(price.rate_per_kg);
  state.notifications = notificationsResult.data || [];

  const selectedPickup = state.activePickups.find(item => item.id === selectedPickupId);
  state.currentPickup = selectedPickup || state.activePickups[0] || null;
  selectedPickupId = state.currentPickup?.id || null;
  await loadPickupContext();
  renderAll();
}

async function loadProfile(user, requiredRole = null) {
  if (!supabase || loadingUserId === user.id) return;
  if (state.user?.id === user.id && (!requiredRole || state.role === requiredRole)) return;
  loadingUserId = user.id;
  try {
    const { data: profile, error } = await supabase.from("profiles")
      .select("id, display_name, phone, role")
      .eq("id", user.id)
      .maybeSingle();
    if (error) throw error;
    if (!profile) {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
      throw new Error(
        "Your account is missing its Recycling Hub profile. Sign out and sign in again, or contact the project owner for account repair."
      );
    }
    if (requiredRole && profile.role !== requiredRole) {
      let message = requiredRole === "recycler"
        ? "This account is not registered as a recycler. Sign in as a user."
        : "This account is registered as a recycler. Use Recycler login instead.";

      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
      throw new Error(message);
    }

    state.user = {
      id: profile.id,
      name: profile.display_name,
      phone: profile.phone,
      email: user.email,
      role: profile.role
    };
    state.role = profile.role;
    selectedPickupId = null;
    $("loginPage").classList.add("hidden");
    $("appPage").classList.remove("hidden");
    hideBox("loginError");
    applyRoleUI();
    navigateTo("dashboard");
    try {
      await refreshData();
    } catch (error) {
      showError(error);
    }
    subscribeToChanges();
  } catch (error) {
    showError(error, "loginError");
  } finally {
    loadingUserId = null;
  }
}

function clearUserSession() {
  if (realtimeChannel && supabase) supabase.removeChannel(realtimeChannel);
  realtimeChannel = null;
  state.user = null;
  state.role = null;
  state.activePickups = [];
  state.currentPickup = null;
  state.history = [];
  state.notifications = [];
  state.chat = [];
  state.userLocation = null;
  pendingLoginRole = null;
  $("appPage").classList.add("hidden");
  $("loginPage").classList.remove("hidden");
  $("loginForm").reset();
  setAuthMode("signin");
}

function subscribeToChanges() {
  if (!supabase || !state.user) return;
  if (realtimeChannel) supabase.removeChannel(realtimeChannel);
  realtimeChannel = supabase.channel(`recycling-hub-${state.user.id}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "pickups" }, scheduleRefresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "material_prices" }, scheduleRefresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "user_locations" }, scheduleRefresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "messages" }, scheduleRefresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "notifications" }, scheduleRefresh)
    .subscribe(status => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        showBox("appError", "Live updates disconnected. Refresh the page to reconnect.");
      }
    });
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshData().catch(error => showError(error));
  }, 250);
}

function renderMapLocation() {
  if (!map || !state.userLocation) return;
  const point = [state.userLocation.latitude, state.userLocation.longitude];
  map.setView(point, 15);
  mapMarker.setLatLng(point)
    .bindPopup(`Shared by ${escapeHTML(state.userLocation.ownerName || "user")}`);
}

function initMap() {
  if (!window.L) {
    showBox("mapNote", "Map tiles could not be loaded. Bookings and messaging are still available.");
    return;
  }
  map = L.map("map").setView([13.277, 77.545], 13);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);
  mapMarker = L.marker([13.277, 77.545]).addTo(map).bindPopup("Select a pickup to view its shared location");
}

function registerServiceWorker() {
  if (!Capacitor.isNativePlatform() && "serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("./sw.js").catch(error => {
      console.error("Could not register the offline app worker.", error);
    });
  }
}

async function handleNativeAuthRedirect(url) {
  let redirect;
  try {
    redirect = new URL(url);
  } catch (error) {
    console.error("Could not parse the authentication redirect.", error);
    return;
  }
  if (
    redirect.protocol !== "com.bedside.recyclinghub:"
    || redirect.hostname !== "auth"
    || redirect.pathname !== "/callback"
  ) return;

  const parameters = new URLSearchParams(redirect.hash.slice(1));
  const description = parameters.get("error_description");
  if (description) {
    showBox("loginError", description);
    return;
  }

  const accessToken = parameters.get("access_token");
  const refreshToken = parameters.get("refresh_token");
  if (!accessToken || !refreshToken || !supabase) {
    showBox("loginError", "The authentication link is incomplete. Request a new email and try again.");
    return;
  }

  const isRecovery = parameters.get("type") === "recovery";
  if (isRecovery) {
    $("loginPage").classList.remove("hidden");
    $("appPage").classList.add("hidden");
    setAuthMode("reset");
    authRequestInProgress = true;
  }
  try {
    const { error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken
    });
    if (error) throw error;
  } catch (error) {
    showError(error, "loginError");
  } finally {
    if (isRecovery) authRequestInProgress = false;
  }
}

async function initializeNativeAuthRedirects() {
  if (!Capacitor.isNativePlatform()) return;
  await App.addListener("appUrlOpen", ({ url }) => handleNativeAuthRedirect(url));
  const launch = await App.getLaunchUrl();
  if (launch?.url) await handleNativeAuthRedirect(launch.url);
}

function setInstallPromptEvents() {
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    installPrompt = event;
    document.querySelectorAll(".install-app-btn").forEach(button => button.classList.remove("hidden"));
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    document.querySelectorAll(".install-app-btn").forEach(button => button.classList.add("hidden"));
  });
  document.querySelectorAll(".install-app-btn").forEach(button => {
    button.addEventListener("click", async () => {
      if (!installPrompt) return;
      const prompt = installPrompt;
      installPrompt = null;
      try {
        await prompt.prompt();
        await prompt.userChoice;
      } catch (error) {
        console.error("Could not open the app installation prompt.", error);
      } finally {
        document.querySelectorAll(".install-app-btn").forEach(installButton => installButton.classList.add("hidden"));
      }
    });
  });
}

function showConfiguredState() {
  if (!supabase) {
    showBox("loginError", "Supabase is not configured. Copy .env.example to .env.local, add your project URL and publishable/anon key, then restart the app.");
  }
}

async function submitAuth(event) {
  event.preventDefault();
  hideBox("loginError");
  if (!supabase) {
    showConfiguredState();
    return;
  }

  const email = $("loginEmail").value.trim();
  const password = $("loginPassword").value;
  authRequestInProgress = true;
  try {
    if (authMode === "reset") {
      const { data, error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      setAuthMode("signin");
      await loadProfile(data.user);
      showBox("loginSuccess", "Your password has been updated.");
      return;
    }

    if (authMode === "signup") {
      const name = $("loginName").value.trim();
      const phone = $("loginPhone").value.trim();
      const digits = phone.replace(/\D/g, "");
      if (!name || digits.length < 7 || digits.length > 15) {
        showBox("loginError", "Enter your name and a valid phone number with 7 to 15 digits.");
        return;
      }
      const recyclerDetails = {
        organization_name: $("recyclerOrganization").value.trim(),
        business_type: $("recyclerBusinessType").value,
        service_area: $("recyclerServiceArea").value.trim()
      };
      if (signUpAccountType === "recycler" && (
        recyclerDetails.organization_name.length < 2
        || !["individual", "business", "nonprofit"].includes(recyclerDetails.business_type)
        || recyclerDetails.service_area.length < 2
      )) {
        showBox("loginError", "Enter your organization name, recycler type, and service area.");
        return;
      }

      const userMetadata = {
        display_name: name,
        phone,
        account_type: signUpAccountType
      };
      if (signUpAccountType === "recycler") {
        Object.assign(userMetadata, recyclerDetails);
      }
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: authRedirectUrl,
          data: userMetadata
        }
      });
      if (error) throw error;

      if (signUpAccountType === "recycler") {
        if (data.session) {
          await loadProfile(data.user);
          showBox("loginSuccess", "Recycler account created. Recycler tools are available now.");
        } else {
          $("loginForm").reset();
          setAuthMode("signin");
          showBox("loginSuccess", "Recycler account created. Sign in to continue.");
        }
        return;
      }

      if (data.session) {
        await loadProfile(data.user);
      } else {
        $("loginForm").reset();
        setAuthMode("signin");
        showBox("loginSuccess", "Account created. Sign in to continue.");
      }
      return;
    }

    pendingLoginRole = authMode === "recycler" ? "recycler" : "user";
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    await loadProfile(data.user, pendingLoginRole);
  } catch (error) {
    if (authMode === "signup" && error?.message === "Database error saving new user") {
      showBox(
        "loginError",
        "Supabase could not create this account. This email may already be registered; try signing in or use Forgot password. If the email is new, check the Supabase Auth logs for a database-side error."
      );
      console.error(error.message, error);
    } else {
      showError(error, "loginError");
    }
  } finally {
    authRequestInProgress = false;
    pendingLoginRole = null;
  }
}

async function resetPassword() {
  if (!supabase) {
    showConfiguredState();
    return;
  }
  const email = $("loginEmail").value.trim();
  hideBox("loginError");
  hideBox("loginSuccess");
  if (!email) {
    showBox("loginError", "Enter your account email first.");
    return;
  }
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: authRedirectUrl });
    if (error) throw error;
    showBox("loginSuccess", "If this account exists, a password reset email has been sent.");
  } catch (error) {
    showError(error, "loginError");
  }
}

async function logout() {
  if (!supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) {
    showError(error);
    return;
  }
  clearUserSession();
}

async function createPickup(event) {
  event.preventDefault();
  hideBox("pickupError");
  const pickup = {
    owner_id: state.user.id,
    waste_type: $("wasteType").value,
    weight: Number($("wasteWeight").value),
    pickup_date: $("pickupDate").value,
    address: $("pickupAddress").value.trim(),
    notes: $("pickupNotes").value.trim(),
    status: "pending"
  };
  if (!pickup.waste_type || !Number.isFinite(pickup.weight) || pickup.weight <= 0 || !pickup.pickup_date || !pickup.address) {
    showBox("pickupError", "Enter a material, positive weight, future date, and pickup address.");
    return;
  }
  if (pickup.pickup_date < pickupDateInput.min) {
    showBox("pickupError", "Pickup date cannot be in the past.");
    return;
  }
  if (state.currentPickup) {
    showBox("pickupError", "You already have an active pickup. Wait for it to be completed first.");
    return;
  }
  try {
    const { error } = await supabase.from("pickups").insert(pickup);
    if (error) throw error;
    $("pickupForm").reset();
    showBox("pickupMessage", "Pickup request submitted.");
    await refreshData();
  } catch (error) {
    showError(error, "pickupError");
  }
}

async function updatePickupStatus(status) {
  const pickup = state.currentPickup;
  if (!pickup || state.role !== "recycler") return;
  if (status === "accepted" && pickup.status !== "pending") return;
  if (status === "completed" && pickup.status !== "accepted") return;
  $("acceptPickupBtn").disabled = true;
  $("completePickupBtn").disabled = true;
  $("clearActivePickupBtn").disabled = true;
  try {
    const { error } = await supabase.from("pickups")
      .update({ status, recycler_id: state.user.id })
      .eq("id", pickup.id);
    if (error) throw error;
    await refreshData();
  } catch (error) {
    showError(error);
    renderPickupControl();
  }
}

async function savePrices() {
  const inputIds = ["pricePlastic", "pricePaper", "priceMetal", "priceGlass", "priceEwaste"];
  if (inputIds.some(id => !$(id).value.trim())) {
    showBox("priceError", "Enter a rate for every material.");
    return;
  }
  const prices = {
    plastic: Number($("pricePlastic").value),
    paper: Number($("pricePaper").value),
    metal: Number($("priceMetal").value),
    glass: Number($("priceGlass").value),
    ewaste: Number($("priceEwaste").value)
  };
  if (Object.values(prices).some(value => !Number.isFinite(value) || value < 0)) {
    showBox("priceError", "Rates must be valid non-negative amounts.");
    return;
  }
  const rows = Object.entries(prices).map(([material, rate_per_kg]) => ({
    material,
    rate_per_kg,
    updated_by: state.user.id
  }));
  try {
    const { error } = await supabase.from("material_prices").upsert(rows, { onConflict: "material" });
    if (error) throw error;
    state.prices = prices;
    hideBox("priceError");
    showBox("priceMessage", "Prices saved for all signed-in users.");
    await refreshData();
  } catch (error) {
    showError(error, "priceError");
  }
}

async function sendChat() {
  const body = $("chatInput").value.trim();
  if (!body || body.length > 500 || !state.currentPickup) return;
  try {
    const { error } = await supabase.from("messages").insert({
      pickup_id: state.currentPickup.id,
      sender_id: state.user.id,
      body
    });
    if (error) throw error;
    $("chatInput").value = "";
    await loadPickupContext();
    renderChat();
  } catch (error) {
    showError(error);
  }
}

async function getCurrentCoordinates() {
  if (Capacitor.isNativePlatform()) {
    let permissions = await Geolocation.checkPermissions();
    if (permissions.location !== "granted" && permissions.coarseLocation !== "granted") {
      permissions = await Geolocation.requestPermissions();
    }
    if (permissions.location !== "granted" && permissions.coarseLocation !== "granted") {
      throw new Error("Location permission was not granted.");
    }
    return Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 15000 });
  }
  if (!navigator.geolocation) throw new Error("Geolocation is not supported on this device.");
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 15000
    });
  });
}

async function shareLocation() {
  try {
    const position = await getCurrentCoordinates();
    const { error } = await supabase.from("user_locations").upsert({
      owner_id: state.user.id,
      latitude: position.coords.latitude,
      longitude: position.coords.longitude
    }, { onConflict: "owner_id" });
    if (error) throw error;
    showBox("mapNote", "Your location was shared with recyclers for your active pickup.");
    await refreshData();
  } catch (error) {
    showBox("mapNote", `Could not share your location: ${error.message}`);
  }
}

async function clearNotifications() {
  try {
    const { error } = await supabase.from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("recipient_id", state.user.id)
      .is("read_at", null);
    if (error) throw error;
    await refreshData();
  } catch (error) {
    showError(error);
  }
}

function toggleTheme() {
  currentTheme = currentTheme === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", currentTheme);
  document.querySelector('meta[name="theme-color"]').content = currentTheme === "dark" ? "#141513" : "#056c67";
  $("themeToggle").textContent = currentTheme === "dark" ? "☀️" : "🌙";
  setTimeout(() => map?.invalidateSize(), 150);
}

function setupNavigation() {
  document.querySelectorAll(".nav-btn, .mobile-nav button").forEach(button => {
    button.addEventListener("click", () => navigateTo(button.dataset.view));
  });
  ["themeToggle", "sidebarThemeBtn", "topThemeBtn"].forEach(id => $(id).addEventListener("click", toggleTheme));
  $("signInModeBtn").addEventListener("click", () => setAuthMode("signin"));
  $("recyclerSignInModeBtn").addEventListener("click", () => setAuthMode("recycler"));
  $("signUpModeBtn").addEventListener("click", () => {
    setSignupAccountType("user");
    setAuthMode("signup");
  });
  $("createUserAccountBtn").addEventListener("click", () => setSignupAccountType("user"));
  $("createRecyclerAccountBtn").addEventListener("click", () => setSignupAccountType("recycler"));
  $("loginForm").addEventListener("submit", submitAuth);
  $("forgotPasswordBtn").addEventListener("click", resetPassword);
  $("logoutBtn").addEventListener("click", logout);
  $("topLogoutBtn").addEventListener("click", logout);
  $("pickupForm").addEventListener("submit", createPickup);
  $("clearBookingBtn").addEventListener("click", () => {
    $("pickupForm").reset();
    hideBox("pickupMessage");
    hideBox("pickupError");
  });
  $("acceptPickupBtn").addEventListener("click", () => updatePickupStatus("accepted"));
  $("completePickupBtn").addEventListener("click", () => updatePickupStatus("completed"));
  $("clearActivePickupBtn").addEventListener("click", () => updatePickupStatus("cancelled"));
  $("savePricesBtn").addEventListener("click", savePrices);
  $("refreshEstimateBtn").addEventListener("click", renderDashboard);
  $("sendChatBtn").addEventListener("click", sendChat);
  $("chatInput").addEventListener("keydown", event => {
    if (event.key === "Enter") sendChat();
  });
  $("clearNotificationsBtn").addEventListener("click", clearNotifications);
  $("shareLocationBtn").addEventListener("click", shareLocation);
  $("trackUserBtn").addEventListener("click", () => {
    if (!state.userLocation) {
      showBox("mapNote", "This customer has not shared a location.");
      return;
    }
    if (!map || !mapMarker) {
      showBox("mapNote", "Map is unavailable. Reconnect and try again.");
      return;
    }
    renderMapLocation();
    mapMarker.openPopup();
    showBox("mapNote", "Showing the selected pickup owner's shared location.");
  });
}

async function initializeAuth() {
  if (!supabase) {
    showConfiguredState();
    return;
  }

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") {
      $("loginPage").classList.remove("hidden");
      $("appPage").classList.add("hidden");
      setAuthMode("reset");
      return;
    }
    if (event === "SIGNED_OUT") {
      if (!authRequestInProgress) clearUserSession();
      return;
    }
    if (session?.user && !authRequestInProgress) {
      const requiredRole = pendingLoginRole;
      setTimeout(() => {
        if (!authRequestInProgress) loadProfile(session.user, requiredRole);
      }, 0);
    }
  });

  const { data, error } = await supabase.auth.getSession();
  if (error) {
    showError(error, "loginError");
    return;
  }
  if (data.session?.user) await loadProfile(data.session.user);
}

setupNavigation();
setAuthMode("signin");
initMap();
setInstallPromptEvents();
registerServiceWorker();
window.addEventListener("pageshow", event => {
  if (event.persisted && state.user) navigateTo("dashboard");
});
Promise.all([initializeNativeAuthRedirects(), initializeAuth()])
  .catch(error => showError(error, "loginError"));
