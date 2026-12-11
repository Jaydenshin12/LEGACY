/* Supabase browser integration for the static thankyounext MVP. */
(() => {
  const config = window.THANKYOUNEXT_SUPABASE || {};
  const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(config.url || "") &&
    typeof config.publishableKey === "string" && config.publishableKey.length > 20 && !config.publishableKey.includes("YOUR_");
  if (!configured || !window.supabase?.createClient) {
    console.info("Supabase is not configured yet. The site remains in demo mode.");
    return;
  }

  const db = window.supabase.createClient(config.url, config.publishableKey);
  window.thankyounextDb = db;
  let admin = false;
  let contactedListingIds = new Map();
  let approvalNotifications = [];
  let unreadNotificationCount = 0;
  window.adminReviewCounts = window.adminReviewCounts || { listings:0, edits:0 };
  const escapeHtml = value => String(value ?? "").replace(/[&<>\"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  const showError = (error, fallback) => {
    console.error(fallback, error);
    toast(error?.message || fallback);
  };
  async function refreshAdminReviewCounts() {
    if (!admin) {
      window.adminReviewCounts = { listings:0, edits:0 };
      window.updateAdminReviewCountBadges?.();
      return;
    }
    const results = await Promise.all([
      db.from("business_listings").select("id", { count:"exact", head:true }).eq("publication_status", "pending"),
      db.from("business_listing_edit_requests").select("id", { count:"exact", head:true }).eq("status", "pending")
    ]);
    const failed = results.find(result => result.error);
    if (failed) {
      console.warn("Could not refresh admin review counts.", failed.error);
      return;
    }
    window.adminReviewCounts = { listings:results[0].count || 0, edits:results[1].count || 0 };
    window.updateAdminReviewCountBadges?.();
  }
  window.updateAdminReviewCountBadges = function () {
    document.querySelectorAll("[data-review-count]").forEach(badge => {
      const category = badge.getAttribute("data-review-count");
      const count = window.adminReviewCounts?.[category] || 0;
      badge.textContent = String(count);
      badge.setAttribute("aria-label", category === "inquiries" ? count + " inquiries received" : count + " items waiting for review");
    });
  };
  const reviewCountBadge = category => {
    const count = window.adminReviewCounts?.[category] || 0;
    return '<span data-review-count="' + category + '" aria-label="' + count + ' items waiting for review" style="display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 6px;margin-left:5px;border-radius:999px;background:#e8f7f4;color:#0d7168;font-size:12px;font-weight:800;line-height:1">' + count + '</span>';
  };
  const safeName = name => String(name || "file").replace(/[^a-zA-Z0-9._-]/g, "_").slice(-100);
  const functionErrorMessage = async (error, fallback) => {
    try {
      if (error?.context && typeof error.context.json === "function") {
        const body = await error.context.json();
        if (body?.error) return body.error;
      }
    } catch (_) {}
    return error?.message || fallback;
  };
  window.toggleAuthPasswordVisibility = button => {
    const input = button.parentElement.querySelector("input");
    const reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    button.setAttribute("aria-pressed", String(reveal));
    button.setAttribute("aria-label", reveal ? "Hide password" : "Show password");
    button.innerHTML = reveal
      ? '<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c5 0 8.5 4.5 9.5 7-.4 1-1.1 2-2.1 3M6.2 6.2C3.9 7.6 2.8 9.6 2.5 12c.8 2 3.8 7 9.5 7 1 0 2-.2 2.9-.5"/></svg>'
      : '<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2.5 12s3.2-7 9.5-7 9.5 7 9.5 7-3.2 7-9.5 7-9.5-7-9.5-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  };

  function setSignedInUser(sessionUser, profile, isAdmin) {
    admin = !!isAdmin;
    if (!sessionUser) approvalNotifications = [];
    user = sessionUser ? {
      id: sessionUser.id,
      name: profile?.full_name || sessionUser.user_metadata?.full_name || sessionUser.email?.split("@")[0] || "Member",
      email: sessionUser.email || "",
      role: admin ? "Admin" : (profile?.role || "Buyer")
    } : null;
    renderNav();
    if (typeof renderMode === "function") renderMode();
  }

  const BUYER_PUBLIC_FIELDS = "buyer_number,headline,min_budget,max_budget,experience,funding,timeline,industries,locations,about,is_public,created_at";
  const BUYER_AUTH_FIELDS = `owner_id,${BUYER_PUBLIC_FIELDS}`;
  function mapBuyerProfile(row, fullName = "") {
    return {
      id:Number(row.buyer_number), ownerId:row.owner_id || null, name:fullName,
      head:row.headline, min:Number(row.min_budget), max:Number(row.max_budget),
      exp:row.experience, fund:row.funding, time:row.timeline,
      inds:row.industries || [], locs:row.locations || [], about:row.about || "",
      visible:!!row.is_public, createdAt:row.created_at
    };
  }

  async function refreshBuyerProfiles() {
    const fields = user ? BUYER_AUTH_FIELDS : BUYER_PUBLIC_FIELDS;
    let query = db.from("buyer_profiles").select(fields).eq("is_public", true).order("created_at", { ascending: false });
    const { data:publicRows, error:publicError } = await query;
    if (publicError) throw publicError;
    let ownRow = null, ownName = "";
    if (user) {
      const [{ data:own, error:ownError }, { data:privateRow, error:privateError }] = await Promise.all([
        db.from("buyer_profiles").select(BUYER_AUTH_FIELDS).eq("owner_id", user.id).maybeSingle(),
        db.from("buyer_profile_private").select("full_name").eq("owner_id", user.id).maybeSingle()
      ]);
      if (ownError) throw ownError;
      if (privateError) throw privateError;
      ownRow = own; ownName = privateRow?.full_name || "";
    }
    const publicProfiles = (publicRows || []).filter(row => !user || row.owner_id !== user.id).map(row => mapBuyerProfile(row));
    BUYERS.splice(0, BUYERS.length, ...publicProfiles);
    myProfile = ownRow ? mapBuyerProfile(ownRow, ownName) : null;
    if (typeof renderBuyers === "function") renderBuyers();
    if (typeof renderMode === "function") renderMode();
  }

  async function loadIdentity(sessionUser) {
    if (!sessionUser) { setSignedInUser(null); return; }
    const [{ data: profile }, { data: isAdmin }] = await Promise.all([
      db.from("profiles").select("full_name,role").eq("id", sessionUser.id).maybeSingle(),
      db.rpc("is_marketplace_admin")
    ]);
    setSignedInUser(sessionUser, profile, isAdmin === true);
    await refreshAdminReviewCounts();
  }

  async function loadDatabaseListings() {
    if (!user) {
      const { data, error } = await db.from("business_listings").select("*").eq("publication_status", "approved").order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    }
    const query = admin
      ? db.from("business_listings").select("*").in("publication_status", ["approved","pending"])
      : db.from("business_listings").select("*").or(`publication_status.eq.approved,owner_id.eq.${user.id}`);
    const { data, error } = await query.order("created_at", { ascending: false });
    if (error) throw error;
    return data || [];
  }

  async function refreshListings() {
    const rows = await loadDatabaseListings();
    const ids = rows.map(row => row.id);
    let privateRows = [], files = [];
    if (user && ids.length) {
      const [{ data: p, error: pe }, { data: f, error: fe }] = await Promise.all([
        db.from("business_listing_private").select("listing_id,business_name").in("listing_id", ids),
        db.from("listing_files").select("listing_id,file_kind,document_kind,storage_path,original_name").in("listing_id", ids)
      ]);
      if (pe) throw pe;
      if (fe) throw fe;
      privateRows = p || []; files = f || [];
    } else if (ids.length) {
      const { data, error } = await db.from("listing_files").select("listing_id,file_kind,storage_path,original_name").in("listing_id", ids).eq("file_kind", "photo");
      if (error) throw error;
      files = data || [];
    }
    const privateById = new Map(privateRows.map(row => [row.listing_id, row]));
    const fileGroups = new Map();
    files.forEach(file => { const group = fileGroups.get(file.listing_id) || []; group.push(file); fileGroups.set(file.listing_id, group); });
    const photoFiles = files.filter(file => file.file_kind === "photo");
    const photoUrls = new Map();
    if (photoFiles.length) {
      const { data, error } = await db.storage.from("seller-submissions").createSignedUrls(photoFiles.map(file => file.storage_path), 3600);
      if (error) console.warn("Could not create listing photo links", error);
      (data || []).forEach((item, i) => { if (item.signedUrl) photoUrls.set(photoFiles[i].storage_path, item.signedUrl); });
    }
    const mapped = rows.map((row, i) => {
      const p = privateById.get(row.id), photos = (fileGroups.get(row.id) || []).filter(file => file.file_kind === "photo").map(file => ({ name:file.original_name, url:photoUrls.get(file.storage_path), storage_path:file.storage_path })).filter(file => file.url);
      return {
        id: -(i + 1), dbId: row.id, listingCode:row.listing_code, contactedAt:contactedListingIds.get(row.id) || null, name: p?.business_name || row.anonymous_title,
        anon: `${row.industry} business`, industry: row.industry, location: row.state, area: row.area,
        price: Number(row.asking_price), revenue: Number(row.annual_revenue), profit: Number(row.annual_profit),
        employees: row.employees ?? "N/A", age: Number(row.years_operating), tag: row.publication_status === "approved" ? "New listing" : "Pending review",
        date: new Date(row.created_at).getTime(), desc: row.description || "Business details available upon inquiry.",
        summary: row.description || "Business succession opportunity.", reason:"Confidential succession opportunity.", assets:"Details available upon inquiry.",
        highlights:["Seller-submitted listing"], image:"", businessPhotos:photos, publicationStatus:row.publication_status,
        mine:row.owner_id === user?.id, ownerEmail:row.owner_id === user?.id ? user.email : "", dv:"pending", listingFiles:fileGroups.get(row.id) || []
      };
    });
    if (user) {
      const { data: editRows, error: editError } = await db.from("business_listing_edit_requests")
        .select("listing_id,proposed_changes,license_original_name,status,admin_note,created_at")
        .eq("owner_id", user.id)
        .order("created_at", { ascending:false });
      if (editError) throw editError;
      const latestEditByListing = new Map();
      (editRows || []).forEach(row => {
        if (!latestEditByListing.has(row.listing_id)) latestEditByListing.set(row.listing_id, row);
      });
      mapped.forEach(item => {
        const edit = latestEditByListing.get(item.dbId);
        if (!edit) return;
        item.pendingEdit = edit.status === "pending" ? {
          changes:edit.proposed_changes, licenseName:edit.license_original_name, submittedAt:edit.created_at
        } : null;
        item.editStatus = edit.status === "approved" ? "Approved" : edit.status === "rejected" ? "Declined" : "Pending";
        item.editNote = edit.admin_note || "";
      });
    }
    businesses.splice(0, businesses.length, ...mapped);
    refreshAll();
    if (typeof renderMode === "function") renderMode();
  }

  async function refreshBuyerListingInterests() {
    contactedListingIds = new Map();
    if (!user) return;
    const { data, error } = await db.from("buyer_listing_interests")
      .select("listing_id,contacted_at")
      .order("contacted_at", { ascending:false });
    if (error) throw error;
    contactedListingIds = new Map((data || []).map(row => [row.listing_id, row.contacted_at]));
    businesses.forEach(item => { item.contactedAt = item.dbId ? (contactedListingIds.get(item.dbId) || null) : null; });
  }

  async function refreshApprovalNotifications(notifyNew = false) {
    if (!user) { approvalNotifications = []; unreadNotificationCount = 0; renderNav(); return; }
    const previousIds = new Set(approvalNotifications.map(item => item.id));
    const [history, unread] = await Promise.all([
      db.from("user_notifications").select("id,title,message,created_at,read_at").order("created_at", { ascending:false }).limit(20),
      db.from("user_notifications").select("id", { count:"exact", head:true }).is("read_at", null)
    ]);
    if (history.error || unread.error) { console.warn("Could not load notification counts.", history.error || unread.error); return; }
    approvalNotifications = history.data || [];
    unreadNotificationCount = unread.count || 0;
    renderNav();
    if (notifyNew) approvalNotifications.filter(item => !item.read_at && !previousIds.has(item.id)).forEach(item => toast(item.title));
  }

  window.openApprovalNotifications = async function () {
    const unread = approvalNotifications.filter(item => !item.read_at);
    if (unread.length) {
      const ids = unread.map(item => item.id);
      const { error } = await db.from("user_notifications").update({ read_at:new Date().toISOString() }).in("id", ids);
      if (error) return showError(error, "Could not mark notifications as read.");
      const readAt = new Date().toISOString();
      approvalNotifications = approvalNotifications.map(item => ids.includes(item.id) ? {...item, read_at:readAt} : item);
      unreadNotificationCount = Math.max(0, unreadNotificationCount - ids.length);
      renderNav();
    }
    const body = approvalNotifications.length
      ? approvalNotifications.map(item => `<div class="sumbox"><div><b>${escapeHtml(item.title)}</b><span>${new Date(item.created_at).toLocaleString()}</span></div><p style="margin:8px 0 0">${escapeHtml(item.message)}</p></div>`).join("")
      : "<p>You have no notifications yet.</p>";
    setModal("Notifications", body);
  };

  // Persist seller cancellation so withdrawn listings disappear from public Browse.
  cancelSellerListing = async function (id) {
    const listing = businesses.find(item => String(item.id) === String(id));
    if (!user || !listing || !listing.mine || !listing.dbId) return toast("You can only cancel your own listing");
    if (listing.publicationStatus === "withdrawn") return;
    if (!confirm("Cancel this succession listing? It will no longer appear to buyers.")) return;

    const { error } = await db.rpc("withdraw_own_listing", { p_listing_id: listing.dbId });
    if (error) return showError(error, "Could not cancel this listing.");

    try {
      await refreshListings();
    } catch (refreshError) {
      showError(refreshError, "Listing cancelled. Refresh the page to update your view.");
      return;
    }
    if (typeof myAccount === "function") myAccount();
    toast("Listing cancelled and removed from Browse.");
  };

  openMyInterests = async function () {
    if (!user) return authModal("login", () => openMyInterests());
    try {
      await refreshBuyerListingInterests();
    } catch (error) {
      return showError(error, "Could not load My Interests.");
    }
    const items = businesses
      .filter(item => saved.has(item.id) || item.contactedAt)
      .sort((a,b) => new Date(b.contactedAt || 0) - new Date(a.contactedAt || 0));
    const cards = items.map(item => {
      const states = [saved.has(item.id) ? "Saved" : "", item.contactedAt ? "Contacted on " + new Date(item.contactedAt).toLocaleDateString() : ""].filter(Boolean);
      return `<article class="sumbox" style="display:block;margin-bottom:10px">
        <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">
          <b>${escapeHtml(item.anon || item.name || "Business listing")}</b>
          <span style="color:var(--teal);font-size:12px;font-weight:700">${escapeHtml(states.join(" · "))}</span>
        </div>
        <div style="margin-top:7px;color:var(--muted);font-size:13px">${escapeHtml(refId(item))} · ${escapeHtml([item.area,item.location].filter(Boolean).join(", "))} · ${escapeHtml(rm(item.price))}</div>
        <button class="btn small" style="margin-top:10px" onclick="closeModal();details(${item.id})">View listing</button>
      </article>`;
    }).join("");
    setModal("My Interests", cards || '<p style="color:var(--muted)">Listings you save or contact will appear here.</p>');
  };

  const _editBusinessBaseWithCurrentFiles = editBusiness;
  window._editPhotoRemovals = window._editPhotoRemovals || {};
  async function renderExistingBusinessFiles(listing, box) {
    const docs = (listing.listingFiles || []).filter(file => file.file_kind === "business_document");
    const photos = listing.businessPhotos || [];
    const docLinks = await Promise.all(docs.map(async file => {
      const { data } = await db.storage.from("seller-submissions").createSignedUrl(file.storage_path, 300);
      const label = file.document_kind === "biz_reg" ? "Business registration" : file.document_kind === "biz_fin" ? "Financial document" : "Business document";
      const link = data?.signedUrl
        ? `<a href="${escapeHtml(data.signedUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(file.original_name)}</a>`
        : escapeHtml(file.original_name);
      return `<li><b>${label}:</b> ${link}</li>`;
    }));
    if (!document.body.contains(box)) return;
    box.innerHTML = docs.length || photos.length
      ? `<div style="font-size:13px"><b>Registered documents</b><ul style="margin:5px 0 10px;padding-left:20px">${docLinks.join("") || "<li>No registered documents</li>"}</ul>${photos.length ? `<b>Current photos — click × to remove</b><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">${photos.map(photo => {
          const removed = window._editPhotoRemovals?.[listing.dbId]?.has(photo.storage_path);
          return `<div style="position:relative;width:88px;opacity:${removed ? ".45" : "1"}"><a href="${escapeHtml(photo.url)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtml(photo.url)}" alt="${escapeHtml(photo.name)}" style="width:88px;height:66px;object-fit:cover;border-radius:6px"></a><button type="button" data-remove-existing-edit-photo="${escapeHtml(photo.storage_path)}" title="${removed ? "Undo removal" : "Remove this photo"}" aria-label="${removed ? "Undo removal of " : "Remove "}${escapeHtml(photo.name)}" style="position:absolute;top:3px;right:3px;border:0;border-radius:50%;background:${removed ? "#255c83" : "#9f3029"};color:#fff;width:24px;height:24px;font-weight:800;cursor:pointer">${removed ? "↶" : "×"}</button>${removed ? `<small style="display:block;color:#9f3029;font-weight:700">Will be removed after approval</small>` : ""}</div>`;
        }).join("")}</div>` : ""}</div>`
      : "No files are currently on record for this listing.";
    box.querySelectorAll("[data-remove-existing-edit-photo]").forEach(button => {
      button.addEventListener("click", () => {
        const path = button.getAttribute("data-remove-existing-edit-photo");
        const removalSet = window._editPhotoRemovals[listing.dbId] || (window._editPhotoRemovals[listing.dbId] = new Set());
        if (removalSet.has(path)) removalSet.delete(path);
        else removalSet.add(path);
        renderExistingBusinessFiles(listing, box).catch(error => console.warn("Could not update photo selection.", error));
      });
    });
  }
  editBusiness = function (id) {
    const listing = businesses.find(item => String(item.id) === String(id));
    const result = _editBusinessBaseWithCurrentFiles(id);
    const box = document.getElementById("existingBusinessFiles");
    if (listing && box && listing.dbId && !listing.pendingEdit) {
      window._editPhotoRemovals[listing.dbId] = new Set();
      box.textContent = "Loading your current files…";
      renderExistingBusinessFiles(listing, box).catch(error => {
        console.warn("Could not load the current business files.", error);
        if (document.body.contains(box)) box.textContent = "Could not load the current files. Please try again.";
      });
    }
    return result;
  };
  window.showEditPendingStatus = function (id) {
    const listing = businesses.find(item => String(item.id) === String(id));
    const request = listing?.pendingEdit;
    if (!request) return toast("No pending edit request was found for this listing.");
    const submitted = request.submittedAt ? new Date(request.submittedAt).toLocaleString() : "Recently";
    setModal("Edit request pending", `<p>Your edit request was submitted on <b>${escapeHtml(submitted)}</b>.</p><p>The current listing remains public while an admin reviews the changes. We’ll email you when a decision is made.</p>`);
  };

  const _renderNav = renderNav;
  renderNav = function () {
    _renderNav();
    if (admin) document.getElementById("navAuth").insertAdjacentHTML("beforeend", '<button class="btn small admin-review admin-dashboard-link" style="order:0" onclick="adminDashboard()">Admin overview</button>');
    if (admin) document.getElementById("navAuth").insertAdjacentHTML("beforeend", '<button class="btn small admin-review" onclick="adminListingQueue()">Review listings ' + reviewCountBadge("listings") + '</button>');
    if (admin) document.getElementById("navAuth").insertAdjacentHTML("beforeend", '<button class="btn small admin-review" onclick="adminInquiries()">Review inquiries</button>');
    if (user && !admin) {
      const unreadCount = unreadNotificationCount;
      const badgeColor = unreadCount ? "#d94c63" : "#e8edf2";
      const badgeText = unreadCount ? "#fff" : "#536174";
      const badge = ` <span aria-label="${unreadCount} unread notifications" style="background:${badgeColor};color:${badgeText};border-radius:99px;padding:1px 7px;font-size:11px;margin-left:3px">${unreadCount}</span>`;
      document.getElementById("navAuth").insertAdjacentHTML("afterbegin", `<button class="btn small" onclick="openApprovalNotifications()">Notifications${badge}</button>`);
    }
  };

  const _coverFor = coverFor;
  coverFor = function (business) { return business?.businessPhotos?.[0]?.url || _coverFor(business); };
  const _details = details;
  details = function (id) {
    _details(id);
    const business = businesses.find(item => String(item.id) === String(id));
    if (business?.dbId) document.querySelector("#modalContent .disclaimer")?.remove();
  };

  authModal = function (mode, next) {
    window._next = next || null;
    const signup = mode === "signup";
    setModal(signup ? "Create your account" : "Welcome back", `
      <div class="disclaimer">Your account is secured by Supabase. We will never ask you for a database secret.</div>
      <div class="tabs"><button class="${signup ? "" : "on"}" onclick="authModal('login',window._next)">Log in</button><button class="${signup ? "on" : ""}" onclick="authModal('signup',window._next)">Sign up</button></div>
      <form onsubmit="doAuth(event,${signup})"><div class="formgrid">
        ${signup ? '<label class="full">Full name<input name="name" required maxlength="120"></label>' : ""}
        <label class="full">Email<input name="email" type="email" required autocomplete="email"></label>
        <label class="full">Password<span style="display:block;position:relative;margin-top:6px"><input name="pw" type="password" required minlength="8" autocomplete="${signup ? "new-password" : "current-password"}" style="margin:0;padding-right:46px"><button type="button" aria-label="Show password" aria-pressed="false" onclick="toggleAuthPasswordVisibility(this)" style="position:absolute;right:5px;top:50%;transform:translateY(-50%);display:grid;place-items:center;width:36px;height:36px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted)"><svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2.5 12s3.2-7 9.5-7 9.5 7 9.5 7-3.2 7-9.5 7-9.5-7-9.5-7Z"/><circle cx="12" cy="12" r="3"/></svg></button></span></label>
        ${signup ? '<label class="full">I am a<select name="role"><option>Buyer</option><option>Seller</option><option>Both</option></select></label>' : ""}
      </div><button class="btn primary" style="margin-top:16px;width:100%">${signup ? "Create account" : "Log in"}</button>
      <p style="text-align:center;font-size:13px;color:var(--muted);margin:14px 0 0">${signup ? "Already registered?" : "New to thankyounext?"} <a href="#" style="color:var(--teal);font-weight:700" onclick="authModal('${signup ? "login" : "signup"}',window._next);return false">${signup ? "Log in" : "Create an account"}</a></p></form>`);
  };

  doAuth = async function (event, signup) {
    event.preventDefault();
    const form = new FormData(event.target), email = String(form.get("email")).trim(), password = String(form.get("pw"));
    const result = signup
      ? await db.auth.signUp({ email, password, options:{ data:{ full_name:String(form.get("name")).trim(), requested_role:String(form.get("role")) }, emailRedirectTo:location.origin } })
      : await db.auth.signInWithPassword({ email, password });
    if (result.error) return showError(result.error, "Could not sign in.");
    if (signup && !result.data.session) {
      setModal("Check your email", '<p>Use the confirmation link we emailed you, then come back here to log in.</p><button class="btn primary" style="width:100%" onclick="closeModal()">Done</button>');
      return;
    }
    await loadIdentity(result.data.user);
    const next = window._next; window._next = null; closeModal(); toast(signup ? "Account created." : "Welcome back.");
    try { await refreshListings(); await refreshBuyerProfiles(); } catch (error) { showError(error, "Signed in, but your marketplace data could not be loaded."); }
    if (next) next();
  };

  logout = async function () {
    const { error } = await db.auth.signOut();
    if (error) return showError(error, "Could not log out.");
    setSignedInUser(null); closeModal();
    Promise.all([refreshListings(),refreshBuyerProfiles()]).catch(error => showError(error, "Could not refresh marketplace data."));
    toast("Logged out");
  };

  const WHATSAPP_CONTACT_NUMBER = "60193268808";
  contactUs = async function (listingId) {
    if (!user) return authModal("login", () => contactUs(listingId));
    if (!["Buyer","Both"].includes(user.role)) return toast("A buyer account is required to contact about this listing.");
    const listing = businesses.find(item => String(item.id) === String(listingId));
    if (!listing) return toast("This listing is no longer available.");
    const details = [
      `Listing code: ${listing.listingCode || refId(listing)}`,
      `Business: ${listing.anon || listing.name || "Business listing"}`,
      `Location: ${[listing.area, listing.location].filter(Boolean).join(", ") || "Not specified"}`,
      Number.isFinite(Number(listing.price)) ? `Asking price: RM ${Number(listing.price).toLocaleString("en-MY")}` : null
    ].filter(Boolean).join("\n");
    const message = `Hi thankyounext, I'm interested in this listing:\n${details}\nPlease share more details.`;
    const chatUrl = `https://wa.me/${WHATSAPP_CONTACT_NUMBER}?text=${encodeURIComponent(message)}`;

    if (listing.dbId) {
      const contactedAt = new Date().toISOString();
      const {error} = await db.from("buyer_listing_interests").upsert({
        buyer_id:user.id, listing_id:listing.dbId, contacted_at:contactedAt
      }, { onConflict:"buyer_id,listing_id" });
      if (error) showError(error, "This listing could not be saved to My Interests.");
      else {
        contactedListingIds.set(listing.dbId, contactedAt);
        listing.contactedAt = contactedAt;
      }
    }
    window.location.assign(chatUrl);
  };
  submitContact = async function (event) {
    event.preventDefault();
    if (!user) return authModal("login", () => contactUs(window._contactListingId));
    const form = new FormData(event.target), listing = businesses.find(b => String(b.id) === String(window._contactListingId));
    const message = [String(form.get("name") || "").trim() && `Name: ${String(form.get("name")).trim()}`, `Email: ${String(form.get("email") || "").trim()}`, String(form.get("message") || "").trim()].filter(Boolean).join("\n\n");
    const { error } = await db.from("buyer_inquiries").insert({ listing_id:listing?.dbId || null, sender_id:user.id, message });
    if (error) return showError(error, "Your inquiry could not be sent.");
    setModal("Inquiry sent", '<div class="ok"><div class="tick">✓</div><h2>Thank you</h2><p style="color:var(--muted)">Your inquiry has been sent securely.</p></div><button class="btn primary" style="width:100%" onclick="closeModal()">Done</button>');
  };

  adminDashboard = async function () {
    if (!admin) return toast("Administrator access is required.");
    const count = (table, column, value) => db.from(table).select("id", { count:"exact", head:true }).eq(column, value);
    const results = await Promise.all([
      count("business_listings","publication_status","pending"),
      count("business_listings","publication_status","approved"),
      count("business_listings","publication_status","rejected"),
      count("business_listing_edit_requests","status","pending"),
      count("business_listing_edit_requests","status","approved"),
      count("business_listing_edit_requests","status","rejected"),
      db.from("buyer_inquiries").select("id", { count:"exact", head:true }),
      db.from("email_delivery_logs").select("id,listing_id,edit_request_id,listing_code,email_type,recipient,status,error_message,created_at,updated_at").order("created_at", { ascending:false }).limit(20)
    ]);
    const failed = results.find(result => result.error);
    if (failed) return showError(failed.error, "Could not load the admin overview.");
    const [pendingListings, approvedListings, rejectedListings, pendingEdits, approvedEdits, rejectedEdits, inquiries] = results.slice(0,7).map(result => result.count || 0);
    const emailLogs = results[7].data || [];
    const tile = (label, value, color) => '<div style="border:1px solid var(--line);border-radius:12px;padding:16px;background:#fff"><div style="color:var(--muted);font-size:13px">' + label + '</div><strong style="display:block;font-size:28px;color:' + color + ';margin-top:4px">' + value + '</strong></div>';
    const emailRows = emailLogs.map(row => {
      const label = row.email_type === "listing_approved" ? "Listing approved" : row.email_type === "edit_rejected" ? "Edit declined" : "Edit approved";
      const status = row.status === "accepted" ? "Accepted by Resend" : row.status === "failed" ? "Failed" : "Sending";
      const color = row.status === "accepted" ? "#16845b" : row.status === "failed" ? "#bd4454" : "#b98227";
      const date = new Date(row.status === "sending" ? row.created_at : (row.updated_at || row.created_at)).toLocaleString();
      const error = row.status === "failed" ? '<p style="margin:7px 0 0;color:#a33142;font-size:13px">' + escapeHtml(row.error_message || "No error details recorded.") + '</p>' : "";
      const retry = row.status === "failed" ? '<button class="btn small" style="margin-top:9px" onclick="retryEmailDelivery(\'' + escapeHtml(row.id) + '\')">Retry email</button>' : "";
      return '<article style="border:1px solid var(--line);border-radius:10px;padding:13px 15px;margin-bottom:9px"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><strong>' + escapeHtml(label + " · " + (row.listing_code || "Listing")) + '</strong><span style="color:' + color + ';font-weight:700">' + escapeHtml(status) + '</span></div><div style="margin-top:5px;color:var(--muted);font-size:13px">' + escapeHtml(row.recipient || "No recipient email") + ' · ' + escapeHtml(date) + '</div>' + error + retry + '</article>';
    }).join("");
    const content = [
      '<p style="color:var(--muted);margin:0 0 18px">A snapshot of submitted listings, seller edit requests, and buyer inquiries.</p>',
      '<h3 style="margin:0 0 10px">Listings</h3>',
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:14px">',
      tile("Waiting for review",pendingListings,"#b98227"),tile("Approved",approvedListings,"#16845b"),tile("Declined",rejectedListings,"#bd4454"),
      '</div><div style="margin-bottom:22px"><button class="btn primary" onclick="adminListingQueue()">Open listing reviews (' + pendingListings + ')</button></div>',
      '<h3 style="margin:0 0 10px">Seller edit requests</h3>',
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:14px">',
      tile("Waiting for review",pendingEdits,"#b98227"),tile("Approved",approvedEdits,"#16845b"),tile("Declined",rejectedEdits,"#bd4454"),
      '</div><div style="margin-bottom:22px"><button class="btn primary" onclick="adminEditQueue()">Open edit reviews (' + pendingEdits + ')</button></div>',
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;border-top:1px solid var(--line);padding-top:16px"><div><h3 style="margin:0 0 4px">Buyer inquiries</h3><span style="color:var(--muted);font-size:13px">' + inquiries + ' total received</span></div><button class="btn" onclick="adminInquiries()">Open inquiries</button></div>',
      '<section style="border-top:1px solid var(--line);margin-top:20px;padding-top:17px"><h3 style="margin:0 0 5px">Recent email attempts</h3><p style="margin:0 0 12px;color:var(--muted);font-size:13px">“Accepted by Resend” means the provider accepted the request; it does not confirm inbox delivery.</p>',
      emailRows || '<p style="color:var(--muted)">No email attempts have been recorded yet.</p>',
      '</section>'
    ].join("");
    setModal("Admin overview", content);
  };

  window.retryEmailDelivery = async function (logId) {
    if (!admin) return toast("Administrator access is required.");
    const { data: row, error } = await db.from("email_delivery_logs")
      .select("id,listing_id,edit_request_id,email_type,status").eq("id", logId).maybeSingle();
    if (error) return showError(error, "Could not load the email attempt.");
    if (!row || row.status !== "failed") return toast("Only failed email attempts can be retried.");
    let result;
    if (row.email_type === "listing_approved") {
      result = await db.functions.invoke("send-listing-approved-email", { body:{ listingId:row.listing_id } });
    } else {
      result = await db.functions.invoke("send-business-edit-approved-email", {
        body:{ requestId:row.edit_request_id, action:row.email_type === "edit_rejected" ? "rejected" : "approved" }
      });
    }
    await adminDashboard();
    if (result.error) return toast(await functionErrorMessage(result.error, "The email retry failed. See the attempt history for details."));
    toast("Resend accepted the email request. Check the attempt history for its status.");
  };

  adminInquiries = async function () {
    if (!admin) return toast("Administrator access is required.");
    const { data: rows, error } = await db.from("buyer_inquiries")
      .select("id,listing_id,message,created_at")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return showError(error, "Could not load inquiries.");

    const listingIds = [...new Set((rows || []).map(row => row.listing_id).filter(Boolean))];
    let listingNames = new Map();
    if (listingIds.length) {
      const { data: listings, error: listingError } = await db.from("business_listings")
        .select("id,anonymous_title").in("id", listingIds);
      if (listingError) return showError(listingError, "Could not load inquiry listings.");
      listingNames = new Map((listings || []).map(listing => [listing.id, listing.anonymous_title]));
    }

    const cards = (rows || []).map(row => {
      const title = row.listing_id ? (listingNames.get(row.listing_id) || "Business listing") : "General inquiry";
      const date = new Date(row.created_at).toLocaleString();
      return `<article style="border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px">
          <strong>${escapeHtml(title)}</strong><span style="color:var(--muted);font-size:13px">${escapeHtml(date)}</span>
        </div>
        <div style="white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55">${escapeHtml(row.message)}</div>
      </article>`;
    }).join("");

    setModal("Buyer inquiries", cards || '<p style="color:var(--muted)">There are no inquiries yet.</p>');
  };

  submitListing = async function (event) {
    event.preventDefault();
    if (!user) return authModal("signup", () => openModal("sell"));
    const fields = event.target.elements, values = Object.fromEntries(new FormData(event.target).entries());
    if (values.industry === "__other") values.industry = String(values.industryOther || "").trim();
    if (!values.industry) return toast("Enter an industry.");
    const photos = selectedBusinessPhotos(fields.business_photos);
    if (photos.length < 2 || photos.length > 8) return toast("Upload 2–8 business photos.");
    if (photos.some(file => !(/\.(jpe?g|png|webp)$/i.test(file.name)) || file.size > 5 * 1024 * 1024)) return toast("Use JPG, PNG or WebP photos up to 5 MB each.");
    const docs = ["biz_reg","biz_fin","biz_other"].flatMap(kind => Array.from(fields[kind]?.files || []).map(file => ({kind,file})));
    if (docs.some(({file}) => !(/\.(pdf|jpe?g|png)$/i.test(file.name)) || file.size > 5 * 1024 * 1024)) return toast("Business documents must be PDF, JPG or PNG up to 5 MB each.");
    const area = values.area === "__other" ? String(values.areaOther || "").trim() : values.area;
    const valuation = typeof valuate === "function" ? valuate(values) : {low:0,high:0,score:0};
    const askingPrice = Number(values.price) || Math.round(((valuation.low + valuation.high) / 2) / 5000) * 5000;
    if (!area || !values.state || !askingPrice || !Number(values.revenue) || Number(values.profit) > Number(values.revenue)) return toast("Check the location and financial details.");

    const row = { owner_id:user.id, anonymous_title:`${values.industry} business in ${area}`, industry:values.industry, state:values.state, area, asking_price:askingPrice, annual_revenue:Number(values.revenue), annual_profit:Number(values.profit), employees:values.employees ? Number(values.employees) : null, years_operating:Number(values.years || 0), description:String(values.desc || "").trim(), publication_status:"pending" };
    const submitButton = event.submitter || event.target.querySelector('button[type="submit"],button:not([type])');
    const submitLabel = submitButton?.textContent || "Submit listing";
    const setProgress = label => { if (submitButton) { submitButton.disabled = !!label; submitButton.textContent = label || submitLabel; } };
    let listingId = null;
    const savedPaths = [];
    const uploads = [...photos.map(file => ({file,file_kind:"photo",document_kind:null})), ...docs.map(({kind,file}) => ({file,file_kind:"business_document",document_kind:kind}))];

    try {
      setProgress("Creating listing…");
      const { data: listing, error: listingError } = await db.from("business_listings").insert(row).select("id").single();
      if (listingError) throw listingError;
      listingId = listing.id;

      let uploadedCount = 0, cursor = 0;
      const metadata = [];
      const workers = Array.from({length:Math.min(3,uploads.length)}, async () => {
        while (cursor < uploads.length) {
          const item = uploads[cursor++];
          const storagePath = `${user.id}/${listingId}/${item.file_kind}/${crypto.randomUUID()}-${safeName(item.file.name)}`;
          const { error } = await db.storage.from("seller-submissions").upload(storagePath, item.file, { upsert:false, contentType:item.file.type || undefined });
          if (error) throw error;
          savedPaths.push(storagePath);
          metadata.push({ listing_id:listingId, owner_id:user.id, file_kind:item.file_kind, document_kind:item.document_kind, storage_path:storagePath, original_name:item.file.name });
          uploadedCount++;
          setProgress(`Uploading files (${uploadedCount}/${uploads.length})…`);
        }
      });
      const outcomes = await Promise.allSettled([
        db.from("business_listing_private").insert({ listing_id:listingId, owner_id:user.id, business_name:String(values.bname).trim() }),
        ...workers
      ]);
      const privateResult = outcomes[0];
      if (privateResult.status === "rejected") throw privateResult.reason;
      if (privateResult.value.error) throw privateResult.value.error;
      const failedUpload = outcomes.slice(1).find(outcome => outcome.status === "rejected");
      if (failedUpload) throw failedUpload.reason;

      setProgress("Finishing your listing…");
      const { error: metadataError } = await db.from("listing_files").insert(metadata);
      if (metadataError) throw metadataError;
    } catch (error) {
      await Promise.allSettled([
        savedPaths.length ? db.storage.from("seller-submissions").remove(savedPaths) : Promise.resolve(),
        listingId ? db.from("business_listings").delete().eq("id", listingId) : Promise.resolve()
      ]);
      setProgress("");
      return showError(error, "The listing was not fully saved. Please try again.");
    }

    setProgress("");
    window._listingRefreshPromise = refreshListings().catch(error => {
      console.warn("Listing saved; refresh failed", error);
    });
    const [label,color] = scoreLabel(valuation.score || 0);
    setModal("Submitted for admin approval", `<div class="ok"><div class="tick">✓</div><h2>Your listing is under review</h2><p style="color:var(--muted)">The confidential business name and files are private. The listing will appear to buyers after an administrator approves it.</p></div><div class="sumbox"><div><span>Readiness score</span><b style="color:${color}">${valuation.score || 0}/100 · ${label}</b></div><div><span>Estimated value</span><b>${rm(valuation.low || 0)} – ${rm(valuation.high || 0)}</b></div><div><span>Asking price</span><b>${rm(askingPrice)}</b></div></div><button class="btn primary" style="width:100%" onclick="closeModal();Promise.resolve(window._listingRefreshPromise).then(()=>openMyListings())">View my listings</button>`);
  };
  window.sendApprovalEmailForListing = async function (listingId) {
    if (!admin) return toast("Administrator access is required.");
    const listing = businesses.find(item => String(item.dbId) === String(listingId));
    if (!listing || listing.publicationStatus !== "approved") return toast("This listing is not approved.");
    if (!confirm("Send the approval email to this listing owner's account email?")) return;
    const { error } = await db.functions.invoke("send-listing-approved-email", { body:{ listingId:listing.dbId } });
    if (error) return toast(await functionErrorMessage(error, "Could not send the approval email."));
    toast("Approval email sent to the listing owner.");
  };
  window.adminListingQueue = async function () {
    if (!admin) return toast("Administrator access is required.");
    try {
      await refreshListings();
    } catch (error) {
      return showError(error, "Could not refresh listings waiting for review.");
    }
    const pending = businesses.filter(b => b.publicationStatus === "pending");
    window.adminReviewCounts.listings = pending.length;
    window.updateAdminReviewCountBadges?.();
    const approved = businesses.filter(b => b.publicationStatus === "approved").slice(0, 10);
    const pendingCards = pending.map(b => `<div class="sumbox"><div><b>${escapeHtml(b.name)}</b><span>${escapeHtml(b.industry)} · ${escapeHtml(b.area)}, ${escapeHtml(b.location)}</span></div><p>Asking ${rm(b.price)} · Revenue ${rm(b.revenue)} · Profit ${rm(b.profit)}</p><div style="display:flex;gap:8px;flex-wrap:wrap">${(b.listingFiles || []).map(file => `<button class="btn small" onclick="openSupabaseListingFile('${escapeHtml(file.storage_path)}')">Review ${file.file_kind === "photo" ? "photo" : "document"}</button>`).join("")}</div><div style="display:flex;gap:8px;margin-top:10px"><button class="btn primary" onclick="approveBusinessListing('${b.id}')">Approve listing</button><button class="btn" onclick="rejectBusinessListing('${b.id}')">Decline</button></div></div>`).join("");
    const approvedCards = approved.map(b => `<div class="sumbox"><div><b>${escapeHtml(b.listingCode || b.name)}</b><span>${escapeHtml(b.industry)} · ${escapeHtml(b.area)}, ${escapeHtml(b.location)}</span></div><button class="btn small" style="margin-top:10px" onclick="sendApprovalEmailForListing('${escapeHtml(b.dbId)}')">Send approval email</button></div>`).join("");
    const body = (pendingCards || "<p>No listing submissions are waiting for review.</p>") +
      (approvedCards ? `<h3 style="margin-top:22px">Recently approved · resend email</h3>${approvedCards}` : "");
    setModal("Business approvals", body);
  };

  submitBusinessEdit = async function (event, id) {
    event.preventDefault();
    const listing = businesses.find(item => String(item.id) === String(id));
    if (!user || !listing || !listing.mine || !listing.dbId) return toast("Only the listing owner can request edits.");
    if (listing.pendingEdit) return toast("This listing already has an edit awaiting admin approval.");
    const form = new FormData(event.target);
    const licenseFile = form.get("license");
    const hasLicense = !!(licenseFile && licenseFile.size);
    if (hasLicense && (!/\.(pdf|jpe?g|png|webp)$/i.test(licenseFile.name) || licenseFile.size > 5 * 1024 * 1024)) {
      return toast("Use a PDF, JPG, PNG or WebP file up to 5 MB.");
    }
    const photoInput = event.target.elements.photos;
    const photoFiles = selectedBusinessPhotos(photoInput);
    const existingPhotoCount = (listing.listingFiles || []).filter(file => file.file_kind === "photo").length;
    const removedPhotoPaths = [...(window._editPhotoRemovals?.[listing.dbId] || new Set())];
    const remainingPhotoCount = existingPhotoCount - removedPhotoPaths.length + photoFiles.length;
    if (photoFiles.length > 8 || remainingPhotoCount > 8) return toast("A listing can have no more than 8 photos.");
    if ((removedPhotoPaths.length || photoFiles.length) && remainingPhotoCount < 2) return toast("Keep at least 2 business photos on your listing.");
    if (photoFiles.some(file => !/\.(jpe?g|png|webp)$/i.test(file.name) || file.size > 5 * 1024 * 1024)) return toast("Use JPG, PNG or WebP photos up to 5 MB each.");
    const revenue = Number(form.get("revenue")), profit = Number(form.get("profit")), price = Number(form.get("price"));
    if (!Number.isFinite(revenue) || revenue <= 0 || !Number.isFinite(profit) || !Number.isFinite(price) || price <= 0) return toast("Check the revenue, profit, and asking price.");
    const employeeInput = String(form.get("employees") || "").trim();
    const changes = {
      name:String(form.get("name") || "").trim(),
      industry:String(form.get("industry") || "").trim(),
      location:String(form.get("location") || "").trim(),
      area:String(form.get("area") || "").trim(),
      revenue, profit, price,
      age:Number(form.get("age")) || 0,
      employees:employeeInput ? Number(employeeInput) : "N/A",
      desc:String(form.get("desc") || "").trim(),
      remove_photo_paths:removedPhotoPaths
    };
    const requestId = crypto.randomUUID();
    const basePath = `${user.id}/${listing.dbId}/edit-requests/${requestId}`;
    const uploadedPaths = [];
    const storage = db.storage.from("seller-submissions");
    const submitButton = event.submitter || event.target.querySelector('button[type="submit"]');
    const submitButtonText = submitButton?.textContent || "Submit changes for admin approval";
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = "Uploading and submitting…";
    }
    const restoreSubmitButton = () => {
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.textContent = submitButtonText;
      }
    };
    const uploads = [];
    if (hasLicense) uploads.push({
      kind:"license",
      path:`${basePath}/license-${safeName(licenseFile.name)}`,
      file:licenseFile
    });
    photoFiles.forEach((photo, index) => uploads.push({
      kind:"photo",
      path:`${basePath}/photo-${index + 1}-${safeName(photo.name)}`,
      file:photo
    }));
    const uploadResults = await Promise.all(uploads.map(async upload => {
      try {
        const { error } = await storage.upload(upload.path, upload.file, {
          contentType:upload.file.type || undefined, upsert:false
        });
        return { ...upload, error };
      } catch (error) {
        return { ...upload, error };
      }
    }));
    uploadedPaths.push(...uploadResults.filter(item => !item.error).map(item => item.path));
    const failedUpload = uploadResults.find(item => item.error);
    if (failedUpload) {
      await storage.remove(uploadedPaths);
      restoreSubmitButton();
      return showError(failedUpload.error, failedUpload.kind === "license"
        ? "Could not upload the replacement business registration."
        : "Could not upload the new business photos.");
    }
    const licensePath = uploadResults.find(item => item.kind === "license")?.path || null;
    const photoFilesForRequest = uploadResults.filter(item => item.kind === "photo")
      .map(item => ({ storage_path:item.path, original_name:item.file.name }));
    const { error: requestError } = await db.from("business_listing_edit_requests").insert({
      listing_id:listing.dbId,
      owner_id:user.id,
      proposed_changes:changes,
      license_storage_path:licensePath,
      license_original_name:hasLicense ? licenseFile.name : null,
      photo_files:photoFilesForRequest
    });
    if (requestError) {
      await storage.remove(uploadedPaths);
      restoreSubmitButton();
      if (requestError.code === "23505") return toast("This listing already has an edit awaiting admin approval.");
      return showError(requestError, "Could not submit changes for admin approval.");
    }
    listing.pendingEdit = {
      changes,
      licenseName:hasLicense ? licenseFile.name : "No replacement document",
      submittedAt:new Date().toISOString()
    };
    listing.editStatus = "Pending";
    listing.editNote = "";
    if (window._editPhotoRemovals) delete window._editPhotoRemovals[listing.dbId];
    closeModal();
    refreshAll();
    renderNav();
    toast("Changes submitted for admin approval.");
  };

  adminEditQueue = async function () {
    if (!admin) return toast("Administrator access is required.");
    try { await refreshListings(); }
    catch (error) { return showError(error, "Could not refresh listings and their current files."); }
    const { data: requests, error } = await db.from("business_listing_edit_requests")
      .select("id,listing_id,owner_id,proposed_changes,license_storage_path,license_original_name,photo_files,created_at")
      .eq("status", "pending")
      .order("created_at", { ascending:true });
    if (error) return showError(error, "Could not load business edit requests.");
    const { data: recentlyReviewed, error: recentError } = await db.from("business_listing_edit_requests")
      .select("id,listing_id,created_at,status")
      .in("status", ["approved","rejected"])
      .order("reviewed_at", { ascending:false })
      .limit(10);
    if (recentError) console.warn("Could not load recently reviewed edit requests.", recentError);
    window.adminReviewCounts.edits = (requests || []).length;
    window.updateAdminReviewCountBadges?.();
    const cards = await Promise.all((requests || []).map(async request => {
      const listing = businesses.find(item => item.dbId === request.listing_id);
      const changes = request.proposed_changes || {};
      const { data: licenseLink } = request.license_storage_path
        ? await db.storage.from("seller-submissions").createSignedUrl(request.license_storage_path, 300)
        : { data:null };
      const licenseHtml = licenseLink?.signedUrl
        ? `<a href="${escapeHtml(licenseLink.signedUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(request.license_original_name)}</a>`
        : "No replacement registration document attached; the current documents will stay on record.";
      const registeredDocs = (listing?.listingFiles || []).filter(file => file.file_kind === "business_document");
      const registeredDocLinks = await Promise.all(registeredDocs.map(async file => {
        const { data } = await db.storage.from("seller-submissions").createSignedUrl(file.storage_path, 300);
        const label = file.document_kind === "biz_reg" ? "Business registration" : file.document_kind === "biz_fin" ? "Financial document" : "Business document";
        const link = data?.signedUrl
          ? `<a href="${escapeHtml(data.signedUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(file.original_name)}</a>`
          : escapeHtml(file.original_name);
        return `<li><b>${label}:</b> ${link}</li>`;
      }));
      const removedPhotoPaths = new Set(Array.isArray(changes.remove_photo_paths) ? changes.remove_photo_paths : []);
      const registeredPhotos = (listing?.businessPhotos || []).map(photo => {
        const removed = removedPhotoPaths.has(photo.storage_path);
        return `<div style="position:relative;opacity:${removed ? ".45" : "1"}"><img src="${escapeHtml(photo.url)}" alt="Current registered business photo" style="width:90px;height:65px;object-fit:cover;border-radius:6px">${removed ? '<small style="display:block;color:#9f3029;font-weight:700">Marked for removal</small>' : ""}</div>`;
      });
      const photos = await Promise.all((request.photo_files || []).map(async photo => {
        const { data } = await db.storage.from("seller-submissions").createSignedUrl(photo.storage_path, 300);
        return data?.signedUrl ? `<img src="${escapeHtml(data.signedUrl)}" alt="Proposed business photo" style="width:90px;height:65px;object-fit:cover;border-radius:6px">` : "";
      }));
      const listingLabel = listing?.listingCode || request.listing_id;
      return `<div class="sumbox"><div><b>${escapeHtml(listing?.name || listingLabel)}</b><span>${escapeHtml(listingLabel)} · ${new Date(request.created_at).toLocaleString()}</span></div><p><b>Proposed changes</b><br>Name: ${escapeHtml(changes.name)} · ${escapeHtml(changes.industry)}<br>Location: ${escapeHtml(changes.area)}, ${escapeHtml(changes.location)}<br>Asking price: ${rm(changes.price)} · Revenue: ${rm(changes.revenue)} · Profit: ${rm(changes.profit)}<br>Years operating: ${escapeHtml(changes.age)} · Employees: ${escapeHtml(changes.employees)}<br>Current registered documents: ${registeredDocLinks.length ? `<ul style="margin:5px 0;padding-left:20px">${registeredDocLinks.join("")}</ul>` : "None on file."}<br>Proposed registration replacement: ${licenseHtml}<br>Description: ${escapeHtml(changes.desc)}</p>${registeredPhotos.length ? `<div style="margin-bottom:10px"><b>Current registered photos</b><div style="display:flex;gap:8px;margin-top:6px">${registeredPhotos.join("")}</div></div>` : ""}${photos.some(Boolean) ? `<div style="margin-bottom:10px"><b>New photos to add</b><div style="display:flex;gap:8px;margin-top:6px">${photos.join("")}</div></div>` : ""}<div style="display:flex;gap:8px"><button class="btn primary" onclick="approveBusinessEditRequest('${escapeHtml(request.id)}')">Approve</button><button class="btn" onclick="rejectBusinessEditRequest('${escapeHtml(request.id)}')">Decline</button></div></div>`;
    }));
    const resendCards = (recentlyReviewed || []).map(request => {
      const listing = businesses.find(item => item.dbId === request.listing_id);
      const listingLabel = listing?.listingCode || request.listing_id;
      const declined = request.status === "rejected";
      const decisionLabel = declined ? "Declined" : "Approved";
      const actionLabel = declined ? "Send decline email" : "Send approval email";
      return `<div class="sumbox"><div><b>${escapeHtml(listing?.name || listingLabel)}</b><span>${escapeHtml(listingLabel)} · ${decisionLabel} · ${new Date(request.created_at).toLocaleString()}</span></div><button class="btn small" style="margin-top:10px" onclick="resendBusinessEditDecisionEmail('${escapeHtml(request.id)}','${request.status}')">${actionLabel}</button></div>`;
    });
    const body = (cards.join("") || "<p>No business edits are waiting for review.</p>") +
      (resendCards.length ? `<h3 style="margin-top:22px">Recently reviewed · resend email</h3>${resendCards.join("")}` : "");
    setModal("Business edit approvals", body);
  };

  window.resendBusinessEditDecisionEmail = async function (requestId, action) {
    if (!admin) return toast("Administrator access is required.");
    const { error } = await db.functions.invoke("send-business-edit-approved-email", { body:{ requestId, action } });
    if (error) return toast(await functionErrorMessage(error, "Could not send the email."));
    toast(action === "rejected" ? "Decline email sent to the listing owner." : "Approval email sent to the listing owner.");
  };
  window.resendBusinessEditApprovalEmail = requestId => window.resendBusinessEditDecisionEmail(requestId, "approved");

  function refreshEditQueueInBackground() {
    adminEditQueue().catch(error => {
      console.warn("Could not refresh the edit review list.", error);
      toast("Decision saved. Refresh the review list to see the latest requests.");
    });
  }
  function sendEditDecisionEmailInBackground(requestId, action, decisionText) {
    db.functions.invoke("send-business-edit-approved-email", { body:{ requestId, action } })
      .then(async ({ error }) => {
        if (error) {
          console.warn("Edit decision saved, but the owner email could not be sent.", error);
          toast(`${decisionText}, but email failed: ${await functionErrorMessage(error, "please retry.")}`);
        } else {
          toast(`${decisionText} and the owner was emailed.`);
        }
      })
      .catch(error => {
        console.warn("Edit decision email request failed.", error);
        toast(`${decisionText}, but the email request failed.`);
      });
  }
  window.approveBusinessEditRequest = async function (requestId) {
    if (!admin) return toast("Administrator access is required.");
    toast("Saving approval…");
    const { error } = await db.rpc("review_business_listing_edit", {
      p_request_id:requestId, p_action:"approve", p_admin_note:""
    });
    if (error) return showError(error, "Could not approve this edit request.");
    toast("Edit approved. Updating the review list and sending the owner an email…");
    refreshEditQueueInBackground();
    sendEditDecisionEmailInBackground(requestId, "approved", "Edit approved");
  };

  window.rejectBusinessEditRequest = async function (requestId) {
    if (!admin) return toast("Administrator access is required.");
    if (!confirm("Decline this business edit request?")) return;
    toast("Saving decline…");
    const { error } = await db.rpc("review_business_listing_edit", {
      p_request_id:requestId, p_action:"reject", p_admin_note:""
    });
    if (error) return showError(error, "Could not decline this edit request.");
    toast("Edit declined. Updating the review list and sending the owner an email…");
    refreshEditQueueInBackground();
    sendEditDecisionEmailInBackground(requestId, "rejected", "Edit request declined");
  };


  window.openSupabaseListingFile = async function (path) {
    const { data, error } = await db.storage.from("seller-submissions").createSignedUrl(path, 300);
    if (error) return showError(error, "That file could not be opened.");
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  };
  approveBusinessListing = async function (id) {
    if (!admin) return toast("Administrator access is required.");
    const listing = businesses.find(b => String(b.id) === String(id)); if (!listing) return;
    toast("Saving approval…");
    const { error } = await db.from("business_listings").update({ publication_status:"approved", updated_at:new Date().toISOString() }).eq("id", listing.dbId);
    if (error) return showError(error, "Could not approve listing.");
    toast("Listing approved. Updating the review list and sending the owner an email…");
    adminListingQueue().catch(error => {
      console.warn("Could not refresh the listing review list.", error);
      toast("Listing approved. Refresh the review list to see the latest items.");
    });
    db.functions.invoke("send-listing-approved-email", { body:{ listingId:listing.dbId } })
      .then(async ({ error:emailError }) => {
        if (emailError) {
          console.warn("Listing approved, but the approval email could not be sent.", emailError);
          toast(`Listing approved, but email failed: ${await functionErrorMessage(emailError, "please try again.")}`);
        } else toast("Listing approved and the owner was emailed.");
      })
      .catch(error => {
        console.warn("Listing approval email request failed.", error);
        toast("Listing approved, but the email request failed.");
      });
  };
  rejectBusinessListing = async function (id) {
    if (!admin) return toast("Administrator access is required.");
    const listing = businesses.find(b => String(b.id) === String(id)); if (!listing) return;
    toast("Saving decline…");
    const { error } = await db.from("business_listings").update({ publication_status:"rejected", updated_at:new Date().toISOString() }).eq("id", listing.dbId);
    if (error) return showError(error, "Could not decline listing.");
    toast("Listing declined. Updating the review list…");
    adminListingQueue().catch(error => {
      console.warn("Could not refresh the listing review list.", error);
      toast("Listing declined. Refresh the review list to see the latest items.");
    });
  };

  saveProfile = async function (event) {
    event.preventDefault();
    if (!user) return authModal("signup", () => go("buyers"));
    const form = new FormData(event.target), industries = [...new Set([...form.getAll("ind"), ...String(form.get("industryOther") || "").split(",").map(value => value.trim()).filter(Boolean)])], locations = form.getAll("loc");
    const name = String(form.get("name") || "").trim();
    const publicText = `${form.get("head") || ""} ${form.get("about") || ""}`;
    const leak = /@|https?:\/\/|www\.|\+?\d[\d\s().-]{7,}\d/i.test(publicText);
    const nameParts = name.split(/\s+/).map(part => part.replace(/[^a-z0-9]/gi, "").toLowerCase()).filter(part => part.length >= 3);
    if (leak || nameParts.some(part => new RegExp(`\\b${part}\\b`, "i").test(publicText))) return toast("Please remove names, phone numbers, email addresses, or links from seller-visible text.");
    if (!name) return toast("Enter your name.");
    if (!industries.length) return toast("Pick at least one preferred industry.");
    const min = Number(form.get("min")), max = Number(form.get("max"));
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max < min) return toast("Check the minimum and maximum budget.");
    const row = {
      owner_id:user.id, headline:String(form.get("head") || "").trim(), min_budget:min, max_budget:max,
      experience:String(form.get("exp")), funding:String(form.get("fund")), timeline:String(form.get("time")),
      industries, locations:locations.length ? locations : ["Anywhere in Malaysia"],
      about:String(form.get("about") || "").trim(), is_public:form.get("vis") === "public", updated_at:new Date().toISOString()
    };
    const { error:profileError } = await db.from("buyer_profiles").upsert(row, { onConflict:"owner_id" });
    if (profileError) return showError(profileError, "Your buyer profile could not be saved.");
    const { error:privateError } = await db.from("buyer_profile_private").upsert({ owner_id:user.id, full_name:name, updated_at:new Date().toISOString() }, { onConflict:"owner_id" });
    if (privateError) return showError(privateError, "Your buyer profile saved, but the private name did not. Please save again.");
    try { await refreshBuyerProfiles(); }
    catch (error) { return showError(error, "Profile saved, but the buyer directory could not be refreshed."); }
    toast(myProfile.visible ? "Profile saved and public." : "Profile saved and private.");
    setBTab(myProfile.visible ? "browse" : "mine");
  };

  toggleProfileVisibility = async function () {
    if (!user) return authModal("login", () => go("buyers"));
    if (!myProfile) return toast("Save your buyer profile first.");
    const visible = !myProfile.visible;
    const { error } = await db.from("buyer_profiles").update({ is_public:visible, updated_at:new Date().toISOString() }).eq("owner_id", user.id);
    if (error) return showError(error, "Could not update your profile visibility.");
    await refreshBuyerProfiles();
    toast(visible ? "Your profile is now public." : "Your profile is now private.");
    renderBuyers();
  };

  db.auth.onAuthStateChange((_event, session) => {
    setTimeout(async () => {
      try { await loadIdentity(session?.user || null); await Promise.all([refreshListings(),refreshBuyerProfiles(),refreshBuyerListingInterests(),refreshApprovalNotifications()]); }
      catch (error) { showError(error, "Could not connect to the marketplace database."); }
    }, 0);
  });
  db.auth.getSession().then(async ({data,error}) => {
    if (error) throw error;
    await loadIdentity(data.session?.user || null);
    await Promise.all([refreshListings(),refreshBuyerProfiles(),refreshBuyerListingInterests(),refreshApprovalNotifications()]);
  }).catch(error => showError(error, "Could not connect to the marketplace database."));
  window.setInterval(() => {
    refreshApprovalNotifications(true);
    refreshAdminReviewCounts();
  }, 60000);
  window.addEventListener("focus", () => {
    refreshApprovalNotifications(true);
    refreshAdminReviewCounts();
  });
})();

