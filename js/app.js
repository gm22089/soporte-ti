import {
  GRADOS_ESCOLARES,
  FALLAS_FRECUENTES,
  OPCIONES_RESOLUCION,
  TIPOS_ATENCION_INICIALES,
  PIEZAS_DANADAS_INICIALES
} from "./config/constants.js";
import { CeCatalogService } from "./services/CeCatalogService.js";
import {
  getLocalDateString,
  getCurrentTimeString,
  buildLocalTimestamp
} from "./utils/dateUtils.js";
import { exportRecordsToCSV } from "./utils/exportUtils.js";
import { FirestoreService } from "./db/FirestoreService.js";
import { ToastManager } from "./ui/ToastManager.js";
import { UIRenderer } from "./ui/UIRenderer.js";

class SoporteTIApp {

  initTheme() {
    const isDark = document.documentElement.classList.contains("dark");
    this.updateThemeIcons(isDark);
  }

  toggleTheme() {
    const html = document.documentElement;
    const isDark = html.classList.toggle("dark");
    try {
      localStorage.setItem("soporte_ti_theme", isDark ? "dark" : "light");
    } catch (e) {
      // Ignorar si Tracking Prevention bloquea localStorage
    }
    this.updateThemeIcons(isDark);
  }

  updateThemeIcons(isDark) {
    const sun = document.getElementById("theme-icon-sun");
    const moon = document.getElementById("theme-icon-moon");
    if (sun) sun.classList.toggle("hidden", !isDark);
    if (moon) moon.classList.toggle("hidden", isDark);
  }

  constructor() {
    this.dbService = new FirestoreService();
    this.ceService = new CeCatalogService();
    this.toast = new ToastManager();
    this.ui = new UIRenderer();

    this.usersList = [];
    this.currentUser = null;
    this.dailyRecords = [];
    this.allHistoricalRecords = [];
    this.historicalListenerActive = false;
    this.adminViewLoaded = false;

    this.activeTab = "general";
    this.selectedDate = getLocalDateString(0);
    this.dailySearchQuery = "";

    this.traeCargador = true;
    this.tipoBeneficiario = "Estudiante";
    this.manualTimeEdited = false;

    this.availableAttentionTypes = [...TIPOS_ATENCION_INICIALES];
    this.availableParts = [...PIEZAS_DANADAS_INICIALES];
    this.selectedDamagedParts = [];

    this.activeRecordForModal = null;
    this.selectedResolution = "Reparación en sede";
  }

  bind(id, event, handler) {
    const el = document.getElementById(id);
    if (el) el.addEventListener(event, handler);
  }

  async init() {
    this.initTheme();
    await this.loadBaseViews();
    this.initStaticOptions();
    this.bindEvents();
    this.setupInputValidations();
    this.startLiveClock();
    this.initCeCatalog();
    this.connectDatabase();
  }

  async initCeCatalog() {
    const statusEl = document.getElementById("ce-catalog-status");
    const list = await this.ceService.loadCatalog();
    if (statusEl) {
      if (list.length > 0) {
        statusEl.textContent = `✓ ${list.length.toLocaleString()} CEs en caché`;
        statusEl.className = "text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded";
      } else {
        statusEl.textContent = "Catálogo offline (ingreso manual disponible)";
        statusEl.className = "text-[11px] font-semibold text-amber-700";
      }
    }
  }

  selectCentroEducativo(ce) {
    const codEl = document.getElementById("rec-codigo-ce");
    const nomEl = document.getElementById("rec-nombre-ce");
    const searchEl = document.getElementById("rec-ce-autocomplete");
    const dropdown = document.getElementById("ce-suggestions-dropdown");
    const counter = document.getElementById("ce-digits-counter");

    if (codEl) codEl.value = ce.codigo;
    if (nomEl) nomEl.value = ce.nombre;
    if (searchEl) searchEl.value = `${ce.codigo} — ${ce.nombre}`;
    if (dropdown) dropdown.classList.add("hidden");
    if (counter) {
      counter.textContent = `${ce.codigo.length}/5`;
      counter.className = "text-[11px] font-mono font-bold text-emerald-600";
    }

    document.getElementById("rec-id-beneficiario")?.focus();
  }

  async loadBaseViews() {
    const partials = [
      { id: "container-general", url: "./views/general.html" },
      { id: "container-recepcion", url: "./views/recepcion.html" },
      { id: "container-soporte", url: "./views/soporte.html" },
      { id: "container-historial", url: "./views/historial.html" },
      { id: "container-modals", url: "./views/modals.html" }
    ];

    await Promise.all(
      partials.map(async ({ id, url }) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`No se pudo cargar ${url} (${res.status})`);
        const container = document.getElementById(id);
        if (container) container.innerHTML = await res.text();
      })
    );

    if (window.lucide) window.lucide.createIcons();
  }

  async ensureAdminViewLoaded() {
    if (this.adminViewLoaded || this.currentUser?.rol !== "ADMIN") return;

    const res = await fetch("./views/admin.html");
    if (!res.ok) return;

    document.getElementById("container-admin").innerHTML = await res.text();
    this.adminViewLoaded = true;
    this.bindAdminEvents();
    if (window.lucide) window.lucide.createIcons();
  }

  ensureHistoricalLoaded() {
    if (this.historicalListenerActive) return;
    this.historicalListenerActive = true;
    this.dbService.subscribeAllRecordsOnceOrLive((records) => {
      this.allHistoricalRecords = records;
      if (this.currentUser) this.refreshUI();
    });
  }

  renderAttentionTypeChips() {
    const attContainer = document.getElementById("attention-type-chips");
    const currentVal = document.getElementById("rec-tipo-atencion")?.value || "Atención Regular";
    if (!attContainer) return;

    attContainer.innerHTML = this.availableAttentionTypes
      .map((tipo) => {
        const isSelected = currentVal.toLowerCase() === tipo.toLowerCase();
        return `<button type="button" data-atencion="${tipo}" class="att-chip px-2.5 py-1 rounded-lg text-xs font-bold border transition ${
          isSelected
            ? "bg-blue-600 text-white border-blue-600 shadow-xs"
            : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
        }">${tipo}</button>`;
      })
      .join("");
      this.toggleSdpField();
  }

  toggleSdpField() {
    const val = (document.getElementById("rec-tipo-atencion")?.value || "").trim().toLowerCase();
    const isSdp = val.includes("sdp");
    const wrapper = document.getElementById("sdp-number-wrapper");
    const sdpInput = document.getElementById("rec-numero-sdp");
    if (!wrapper || !sdpInput) return;

    wrapper.classList.toggle("hidden", !isSdp);
    sdpInput.required = isSdp;
    if (!isSdp) {
      sdpInput.value = "";
    }
  }

  async handleAddNewAttentionTag() {
    const input = document.getElementById("rec-tipo-atencion");
    if (!input) return;
    const raw = input.value.trim();
    if (!raw) return;

    const formatted = raw.charAt(0).toUpperCase() + raw.slice(1);
    const existing = this.availableAttentionTypes.find((t) => t.toLowerCase() === formatted.toLowerCase());
    input.value = existing || formatted;

    if (existing) {
      this.renderAttentionTypeChips();
      this.toast.show(`La etiqueta "${existing}" ya existe en la lista.`, "info");
      return;
    }

    try {
      await this.dbService.addAttentionTypeTag(formatted);
      this.toast.show(`Tipo de atención "${formatted}" guardado para todos.`, "success");
    } catch (err) {
      this.toast.show("No se pudo guardar la etiqueta en Firestore.", "error");
    }
  }

  renderFinishPartsSelector() {
    const container = document.getElementById("finish-parts-container");
    const countEl = document.getElementById("finish-parts-count");
    if (!container) return;

    if (countEl) {
      countEl.textContent = `${this.selectedDamagedParts.length} seleccionadas`;
    }

    container.innerHTML = this.availableParts
      .map((part) => {
        const isSelected = this.selectedDamagedParts.includes(part);
        return `
          <button type="button" data-part="${part}" class="part-tag-btn px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition flex items-center gap-1.5 ${
            isSelected
              ? "bg-rose-600 text-white border-rose-600 shadow-xs"
              : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
          }">
            <span>${isSelected ? "✓" : "+"}</span>
            <span>${part}</span>
          </button>
        `;
      })
      .join("");

    container.querySelectorAll(".part-tag-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = btn.dataset.part;
        if (this.selectedDamagedParts.includes(p)) {
          this.selectedDamagedParts = this.selectedDamagedParts.filter((item) => item !== p);
        } else {
          this.selectedDamagedParts.push(p);
        }
        this.renderFinishPartsSelector();
      });
    });
  }

  async handleAddNewPartTag() {
    const input = document.getElementById("input-new-part-tag");
    if (!input) return;
    const raw = input.value.trim();
    if (!raw) return;

    const formatted = raw.charAt(0).toUpperCase() + raw.slice(1);
    const existing = this.availableParts.find((p) => p.toLowerCase() === formatted.toLowerCase());
    const targetName = existing || formatted;

    if (!this.selectedDamagedParts.includes(targetName)) {
      this.selectedDamagedParts.push(targetName);
    }

    input.value = "";

    if (!existing) {
      try {
        await this.dbService.addCustomPartTag(formatted);
        this.toast.show(`Etiqueta "${formatted}" guardada para todo el taller.`, "success");
      } catch (err) {
        this.toast.show("No se pudo guardar la nueva etiqueta en Firestore.", "error");
      }
    } else {
      this.renderFinishPartsSelector();
      this.toast.show(`La pieza "${existing}" ya existía y fue seleccionada.`, "info");
    }
  }

  initStaticOptions() {
    this.renderAttentionTypeChips();

    const fillSelect = (id, items) => {
      const el = document.getElementById(id);
      if (el) el.innerHTML = items.map((val) => `<option value="${val}">${val}</option>`).join("");
    };

    fillSelect("rec-grado", GRADOS_ESCOLARES);
    fillSelect("edit-rec-grado", GRADOS_ESCOLARES);

    const recFecha = document.getElementById("rec-fecha");
    const recHora = document.getElementById("rec-hora");
    if (recFecha) recFecha.value = getLocalDateString(0);
    if (recHora) recHora.value = getCurrentTimeString();

    const chipsContainer = document.getElementById("damage-chips-container");
    if (chipsContainer) {
      chipsContainer.innerHTML = FALLAS_FRECUENTES.map(
        (falla) =>
          `<button type="button" data-falla="${falla}" class="damage-chip px-3 py-1.5 rounded-lg text-xs font-semibold border bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100 transition">+ ${falla}</button>`
      ).join("");
    }
  }

  syncPersonnelSelects() {
    const nombres = this.usersList.map((u) => u.nombre);
    if (nombres.length === 0) return;

    const buildOptions = (includeEmpty = false) => {
      const emptyOpt = includeEmpty ? `<option value="">Sin asignar</option>` : "";
      return emptyOpt + nombres.map((n) => `<option value="${n}">${n}</option>`).join("");
    };

    const recInput = document.getElementById("rec-tecnico-recepcion");
    if (this.currentUser && recInput) recInput.value = this.currentUser.nombre;

    const ticketSelect = document.getElementById("rec-tecnico-ticket");
    if (ticketSelect) {
      ticketSelect.innerHTML = buildOptions();
      if (this.currentUser && nombres.includes(this.currentUser.nombre)) {
        ticketSelect.value = this.currentUser.nombre;
      }
    }

    const editRec = document.getElementById("edit-rec-tec-rec");
    const editTkt = document.getElementById("edit-rec-tec-tkt");
    const editRep = document.getElementById("edit-rec-tec-rep");
    if (editRec) editRec.innerHTML = buildOptions();
    if (editTkt) editTkt.innerHTML = buildOptions();
    if (editRep) editRep.innerHTML = buildOptions(true);
  }

  subscribeActiveDate() {
    const statusBadge = document.getElementById("db-status-badge");
    const errorBanner = document.getElementById("db-error-banner");
    const errorText = document.getElementById("db-error-text");

    this.dbService.subscribeRecordsByDate(
      this.selectedDate,
      (records) => {
        this.dailyRecords = records;
        errorBanner.classList.add("hidden");
        statusBadge.className =
          "hidden sm:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-500/20 text-emerald-300 border border-emerald-500/30";
        statusBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> Firestore en vivo`;
        if (this.currentUser) this.refreshUI();
      },
      (errMsg) => {
        errorBanner.classList.remove("hidden");
        errorText.textContent = errMsg;
      }
    );
  }

  connectDatabase() {
    const loginStatus = document.getElementById("login-status-msg");
    const loginBtn = document.getElementById("btn-login-submit");

    this.dbService.initAuth(
      () => {
        this.dbService.subscribeAttentionTypes((typesList) => {
          this.availableAttentionTypes = typesList;
          this.renderAttentionTypeChips();
        });

        this.dbService.subscribeCustomParts((partsList) => {
          this.availableParts = partsList;
          if (!document.getElementById("modal-finish")?.classList.contains("hidden")) {
            this.renderFinishPartsSelector();
          }
        });

        this.dbService.subscribeUsers((users) => {
          this.usersList = users;
          loginStatus.textContent = `Conexión lista (${users.length} cuentas autorizadas)`;
          loginStatus.className = "text-xs text-center text-emerald-800 bg-emerald-50 border border-emerald-200 py-2 px-3 rounded-lg";
          loginBtn.disabled = false;

          this.syncPersonnelSelects();
          this.restoreSavedSession();
          if (this.currentUser) this.refreshUI();
        });

        this.subscribeActiveDate();
      },
      (authErr) => {
        loginStatus.textContent = authErr;
        loginStatus.className = "text-xs text-center text-red-700 bg-red-50 border border-red-200 py-2 px-3 rounded-lg";
      }
    );
  }

  restoreSavedSession() {
    if (this.currentUser) return;
    const savedUsername = sessionStorage.getItem("soporte_ti_user");
    if (!savedUsername) return;

    const found = this.usersList.find((u) => u.usuario === savedUsername);
    if (found) this.applyLoggedInUser(found);
  }

  async applyLoggedInUser(userObj) {
    this.currentUser = userObj;
    sessionStorage.setItem("soporte_ti_user", userObj.usuario);

    document.getElementById("login-screen").classList.add("hidden");
    document.getElementById("app-shell").classList.remove("hidden");
    document.getElementById("app-shell").classList.add("flex");

    document.getElementById("header-user-name").textContent = userObj.nombre;
    document.getElementById("header-user-role").textContent = userObj.rol;

    const adminTab = document.getElementById("nav-tab-admin");
    if (userObj.rol === "ADMIN") {
      await this.ensureAdminViewLoaded();
      this.ensureHistoricalLoaded();
      adminTab.classList.remove("hidden");
      adminTab.classList.add("inline-flex");
    } else {
      adminTab.classList.add("hidden");
      adminTab.classList.remove("inline-flex");
      document.getElementById("container-admin").innerHTML = "";
      this.adminViewLoaded = false;
    }

    this.syncPersonnelSelects();
    this.refreshUI();
  }

  logout() {
    this.currentUser = null;
    sessionStorage.removeItem("soporte_ti_user");
    document.getElementById("app-shell").classList.add("hidden");
    document.getElementById("app-shell").classList.remove("flex");
    document.getElementById("login-screen").classList.remove("hidden");
    document.getElementById("login-password").value = "";
    this.switchTab("general");
  }

  startLiveClock() {
    setInterval(() => {
      if (!this.manualTimeEdited) {
        const horaInput = document.getElementById("rec-hora");
        if (horaInput) horaInput.value = getCurrentTimeString();
      }
      if (this.currentUser && (this.activeTab === "general" || this.activeTab === "soporte")) {
        this.refreshUI();
      }
    }, 5000);
  }

  changeSelectedDate(newDate) {
    if (!newDate || newDate === this.selectedDate) return;
    this.selectedDate = newDate;
    this.subscribeActiveDate();
  }

  setupInputValidations() {
    const enforceOnlyLetters = (id) => {
      this.bind(id, "input", (e) => {
        e.target.value = e.target.value.replace(/[^a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s'.-]/g, "");
      });
    };

    enforceOnlyLetters("rec-nombre-beneficiario");
    enforceOnlyLetters("rec-nombre-responsable");
    enforceOnlyLetters("edit-rec-nombre-ben");
    enforceOnlyLetters("edit-rec-nombre-resp");

    const formatDUI = (val) => {
      const digits = val.replace(/\D/g, "").slice(0, 9);
      return digits.length > 8 ? `${digits.slice(0, 8)}-${digits.slice(8)}` : digits;
    };

    this.bind("rec-dui-responsable", "input", (e) => {
      e.target.value = formatDUI(e.target.value);
    });
    this.bind("edit-rec-dui-resp", "input", (e) => {
      e.target.value = formatDUI(e.target.value);
    });

    this.bind("rec-id-beneficiario", "input", (e) => {
      if (this.tipoBeneficiario === "Docente") {
        e.target.value = formatDUI(e.target.value);
      } else {
        e.target.value = e.target.value.replace(/\D/g, "").slice(0, 12);
      }
    });

    this.bind("edit-rec-id-ben", "input", (e) => {
      const tipo = document.getElementById("edit-rec-tipo-ben")?.value;
      if (tipo === "Docente") {
        e.target.value = formatDUI(e.target.value);
      } else {
        e.target.value = e.target.value.replace(/\D/g, "").slice(0, 12);
      }
    });

    const formatPhone = (val) => {
      const digits = val.replace(/\D/g, "").slice(0, 8);
      return digits.length > 4 ? `${digits.slice(0, 4)}-${digits.slice(4)}` : digits;
    };

    this.bind("rec-celular", "input", (e) => {
      e.target.value = formatPhone(e.target.value);
    });
    this.bind("edit-rec-celular", "input", (e) => {
      e.target.value = formatPhone(e.target.value);
    });
  }

  bindEvents() {
    this.bind("btn-toggle-theme", "click", () => this.toggleTheme());
    this.bind("btn-cancel-other-tech", "click", () => this.closeModal("modal-confirm-other-tech"));
    this.bind("btn-proceed-other-tech", "click", () => {
      const record = this.activeRecordForModal;
      this.closeModal("modal-confirm-other-tech");
      if (record) this.openFinishModal(record);
    });

    this.bind("attention-type-chips", "click", (e) => {
      const btn = e.target.closest(".att-chip");
      if (!btn) return;
      const input = document.getElementById("rec-tipo-atencion");
      if (input) {
        input.value = btn.dataset.atencion;
        this.renderAttentionTypeChips();
      }
    });
    this.bind("rec-tipo-atencion", "input", () => this.renderAttentionTypeChips());
    this.bind("btn-save-attention-tag", "click", () => this.handleAddNewAttentionTag());

    this.bind("btn-add-part-tag", "click", () => this.handleAddNewPartTag());
    this.bind("input-new-part-tag", "keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.handleAddNewPartTag();
      }
    });

    this.bind("form-login", "submit", async (e) => {
      e.preventDefault();
      const username = document.getElementById("login-username").value.trim().toLowerCase();
      const password = document.getElementById("login-password").value.trim();
      const errBox = document.getElementById("login-error");

      const matched = this.usersList.find(
        (u) => u.usuario.toLowerCase() === username && String(u.password) === password
      );

      if (!matched) {
        errBox.textContent = "Usuario o contraseña incorrectos.";
        errBox.classList.remove("hidden");
        return;
      }

      errBox.classList.add("hidden");
      await this.applyLoggedInUser(matched);
      this.toast.show(`Bienvenido, ${matched.nombre} (${matched.rol})`, "success");
    });

    this.bind("btn-logout", "click", () => this.logout());

    document.querySelectorAll(".nav-tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => this.switchTab(btn.dataset.tab));
    });

    this.bind("btn-date-yesterday", "click", () => this.changeSelectedDate(getLocalDateString(-1)));
    this.bind("btn-date-today", "click", () => this.changeSelectedDate(getLocalDateString(0)));
    this.bind("input-selected-date", "change", (e) => this.changeSelectedDate(e.target.value));

    this.bind("input-daily-search", "input", (e) => {
      this.dailySearchQuery = e.target.value;
      const clearBtn = document.getElementById("btn-clear-daily-search");
      if (clearBtn) clearBtn.classList.toggle("hidden", !this.dailySearchQuery);
      this.refreshUI();
    });
    this.bind("btn-clear-daily-search", "click", () => {
      this.dailySearchQuery = "";
      document.getElementById("input-daily-search").value = "";
      document.getElementById("btn-clear-daily-search").classList.add("hidden");
      this.refreshUI();
    });

    this.bind("btn-new-reception-date", "click", () => {
      document.getElementById("rec-fecha").value = this.selectedDate;
      this.switchTab("recepcion");
    });

    this.bind("btn-focus-scanner", "click", () => document.getElementById("rec-serie")?.focus());
    this.bind("rec-serie", "keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const cleaned = e.target.value.trim().toUpperCase();
        if (cleaned) {
          e.target.value = cleaned;
          const badge = document.getElementById("scan-flash-badge");
          if (badge) {
            badge.classList.remove("hidden");
            setTimeout(() => badge.classList.add("hidden"), 1800);
          }
          document.getElementById("rec-ce-autocomplete")?.focus();
        }
      }
    });

    this.bind("btn-rec-hoy", "click", () => {
      document.getElementById("rec-fecha").value = getLocalDateString(0);
    });
    this.bind("rec-hora", "input", () => {
      this.manualTimeEdited = true;
    });
    this.bind("btn-rec-ahora", "click", () => {
      this.manualTimeEdited = false;
      document.getElementById("rec-hora").value = getCurrentTimeString();
    });
    this.bind("btn-same-tech", "click", () => {
      if (this.currentUser) {
        document.getElementById("rec-tecnico-ticket").value = this.currentUser.nombre;
      }
    });

    const ceSearchInput = document.getElementById("rec-ce-autocomplete");
    const ceDropdown = document.getElementById("ce-suggestions-dropdown");
    const ceClearBtn = document.getElementById("btn-clear-ce-search");

    if (ceSearchInput && ceDropdown) {
      ceSearchInput.addEventListener("input", (e) => {
        const val = e.target.value;
        if (ceClearBtn) ceClearBtn.classList.toggle("hidden", !val);

        const matches = this.ceService.search(val);
        if (matches.length === 0) {
          ceDropdown.classList.add("hidden");
          return;
        }

        ceDropdown.innerHTML = matches
          .map(
            (ce) => `
            <button type="button" data-ce-code="${ce.codigo}" class="ce-suggestion-item w-full text-left px-4 py-2.5 hover:bg-indigo-50 transition flex items-start justify-between gap-3">
              <div>
                <span class="font-mono font-extrabold text-xs text-indigo-700 bg-indigo-100 px-2 py-0.5 rounded mr-2">${ce.codigo}</span>
                <span class="text-xs font-bold text-slate-900">${ce.nombre}</span>
                ${ce.ubicacion ? `<span class="block text-[11px] text-slate-500 mt-0.5 ml-14">${ce.ubicacion}</span>` : ""}
              </div>
            </button>
          `
          )
          .join("");
        ceDropdown.classList.remove("hidden");
      });

      ceDropdown.addEventListener("click", (e) => {
        const itemBtn = e.target.closest(".ce-suggestion-item");
        if (!itemBtn) return;
        const foundCE = this.ceService.catalog.find((c) => c.codigo === itemBtn.dataset.ceCode);
        if (foundCE) this.selectCentroEducativo(foundCE);
      });
    }

    if (ceClearBtn) {
      ceClearBtn.addEventListener("click", () => {
        ceSearchInput.value = "";
        ceClearBtn.classList.add("hidden");
        ceDropdown.classList.add("hidden");
        ceSearchInput.focus();
      });
    }

    this.bind("rec-codigo-ce", "input", (e) => {
      const ceInput = e.target;
      ceInput.value = ceInput.value.replace(/\D/g, "").slice(0, 5);
      const counter = document.getElementById("ce-digits-counter");
      if (counter) {
        counter.textContent = `${ceInput.value.length}/5`;
        counter.className = `text-[11px] font-mono font-bold ${
          ceInput.value.length === 5 ? "text-emerald-600" : "text-slate-400"
        }`;
      }
      if (ceInput.value.length === 5) {
        const exactCE = this.ceService.catalog.find((c) => c.codigo === ceInput.value);
        if (exactCE) {
          document.getElementById("rec-nombre-ce").value = exactCE.nombre;
        }
      }
    });

    this.bind("btn-cargador-si", "click", () => {
      this.traeCargador = true;
      document.getElementById("btn-cargador-si").className = "py-2.5 px-3 rounded-xl text-sm font-bold border-2 flex items-center justify-center gap-1.5 transition bg-emerald-600 text-white border-emerald-600 shadow-sm";
      document.getElementById("btn-cargador-no").className = "py-2.5 px-3 rounded-xl text-sm font-bold border-2 flex items-center justify-center gap-1.5 transition bg-white text-slate-600 border-slate-300 hover:bg-slate-50";
    });
    this.bind("btn-cargador-no", "click", () => {
      this.traeCargador = false;
      document.getElementById("btn-cargador-no").className = "py-2.5 px-3 rounded-xl text-sm font-bold border-2 flex items-center justify-center gap-1.5 transition bg-rose-600 text-white border-rose-600 shadow-sm";
      document.getElementById("btn-cargador-si").className = "py-2.5 px-3 rounded-xl text-sm font-bold border-2 flex items-center justify-center gap-1.5 transition bg-white text-slate-600 border-slate-300 hover:bg-slate-50";
    });

    this.bind("btn-tipo-estudiante", "click", () => {
      this.tipoBeneficiario = "Estudiante";
      document.getElementById("btn-tipo-estudiante").className = "px-4 py-2 rounded-lg text-xs font-bold transition bg-slate-900 text-white shadow";
      document.getElementById("btn-tipo-docente").className = "px-4 py-2 rounded-lg text-xs font-bold transition text-slate-600 hover:text-slate-900";
      document.getElementById("label-id-beneficiario").textContent = "NIE del estudiante *";
      document.getElementById("label-nombre-beneficiario").textContent = "Nombre del estudiante *";
      document.getElementById("rec-id-beneficiario").value = "";
      document.getElementById("rec-grado").value = "1° Grado";
    });
    this.bind("btn-tipo-docente", "click", () => {
      this.tipoBeneficiario = "Docente";
      document.getElementById("btn-tipo-docente").className = "px-4 py-2 rounded-lg text-xs font-bold transition bg-slate-900 text-white shadow";
      document.getElementById("btn-tipo-estudiante").className = "px-4 py-2 rounded-lg text-xs font-bold transition text-slate-600 hover:text-slate-900";
      document.getElementById("label-id-beneficiario").textContent = "DUI del docente *";
      document.getElementById("label-nombre-beneficiario").textContent = "Nombre del docente *";
      document.getElementById("rec-id-beneficiario").value = "";
      document.getElementById("rec-grado").value = "Docente / No aplica";
    });

    this.bind("damage-chips-container", "click", (e) => {
      const btn = e.target.closest(".damage-chip");
      if (!btn) return;
      const falla = btn.dataset.falla;
      const textarea = document.getElementById("rec-dano");
      const parts = textarea.value.split(",").map((p) => p.trim()).filter(Boolean);
      textarea.value = parts.includes(falla)
        ? parts.filter((p) => p !== falla).join(", ")
        : [...parts, falla].join(", ");
    });

    this.bind("form-recepcion", "submit", (e) => this.handleReceptionSubmit(e));

    document.addEventListener("click", (e) => {
      if (ceDropdown && !e.target.closest("#rec-ce-autocomplete") && !e.target.closest("#ce-suggestions-dropdown")) {
        ceDropdown.classList.add("hidden");
      }

      const actionBtn = e.target.closest("[data-action]");
      if (actionBtn) {
        const record =
          this.dailyRecords.find((r) => r.id === actionBtn.dataset.id) ||
          this.allHistoricalRecords.find((r) => r.id === actionBtn.dataset.id);
        if (!record) return;

        const action = actionBtn.dataset.action;
        if (action === "detail") this.openDetailModal(record);
        if (action === "grab") this.grabEquipmentDirectly(record);
        if (action === "finish") this.openFinishModal(record);
        if (action === "finish-locked") this.openOtherTechConfirmModal(record);
        if (action === "edit" && this.currentUser?.rol === "ADMIN") this.openEditRecordModal(record);
        if (action === "delete" && this.currentUser?.rol === "ADMIN") this.openDeleteModal(record);
      }

      const userBtn = e.target.closest("[data-user-action]");
      if (userBtn && this.currentUser?.rol === "ADMIN") {
        const targetUser = this.usersList.find((u) => u.id === userBtn.dataset.uid);
        if (!targetUser) return;

        if (userBtn.dataset.userAction === "edit") {
          document.getElementById("admin-user-id").value = targetUser.id;
          document.getElementById("admin-user-nombre").value = targetUser.nombre;
          document.getElementById("admin-user-rol").value = targetUser.rol;
          document.getElementById("admin-user-username").value = targetUser.usuario;
          document.getElementById("admin-user-password").value = targetUser.password;
          document.getElementById("admin-form-title").textContent = "Editando Usuario";
          document.getElementById("btn-cancel-edit-user").classList.remove("hidden");
        }

        if (userBtn.dataset.userAction === "delete") {
          if (targetUser.id === this.currentUser.id) {
            this.toast.show("No puedes eliminar tu propio usuario activo.", "error");
            return;
          }
          this.dbService.deleteUser(targetUser.id).then(() => {
            this.toast.show(`Usuario ${targetUser.nombre} eliminado.`, "success");
          });
        }
      }
    });

    this.bind("btn-close-edit-record", "click", () => this.closeModal("modal-edit-record"));
    this.bind("btn-cancel-edit-record", "click", () => this.closeModal("modal-edit-record"));
    this.bind("form-edit-record", "submit", (e) => this.confirmAdminEditRecord(e));

    this.bind("btn-cancel-finish", "click", () => this.closeModal("modal-finish"));
    this.bind("btn-close-finish", "click", () => this.closeModal("modal-finish"));
    this.bind("btn-confirm-finish", "click", () => this.confirmFinishRepair());

    this.bind("btn-close-detail", "click", () => this.closeModal("modal-detail"));
    this.bind("btn-close-detail-footer", "click", () => this.closeModal("modal-detail"));

    this.bind("btn-cancel-delete", "click", () => this.closeModal("modal-delete"));
    this.bind("btn-confirm-delete", "click", () => this.confirmDeleteRecord());

    ["global-search", "global-date", "global-status", "global-resolution"].forEach((id) => {
      this.bind(id, "input", () => this.refreshUI());
      this.bind(id, "change", () => this.refreshUI());
    });

    this.bind("btn-clear-global-filters", "click", () => {
      document.getElementById("global-search").value = "";
      document.getElementById("global-date").value = "";
      document.getElementById("global-status").value = "TODOS";
      document.getElementById("global-resolution").value = "TODAS";
      this.refreshUI();
    });

    this.bind("btn-export-csv", "click", () => {
      const list = this.getFilteredGlobalRecords();
      if (list.length === 0) {
        this.toast.show("No hay registros para exportar.", "error");
        return;
      }
      exportRecordsToCSV(list);
      this.toast.show(`Exportados ${list.length} registros a CSV.`, "success");
    });
  }

  bindAdminEvents() {
    this.bind("form-admin-user", "submit", async (e) => {
      e.preventDefault();
      if (this.currentUser?.rol !== "ADMIN") return;

      const userId = document.getElementById("admin-user-id").value;
      const nombre = document.getElementById("admin-user-nombre").value.trim();
      const rol = document.getElementById("admin-user-rol").value;
      const usuario = document.getElementById("admin-user-username").value.trim().toLowerCase();
      const password = document.getElementById("admin-user-password").value.trim();

      const duplicate = this.usersList.find((u) => u.usuario.toLowerCase() === usuario && u.id !== userId);
      if (duplicate) {
        this.toast.show("Ese nombre de usuario ya existe. Elige otro.", "error");
        return;
      }

      try {
        if (userId) {
          await this.dbService.updateUser(userId, { nombre, rol, usuario, password });
          this.toast.show(`Usuario ${nombre} actualizado.`, "success");
        } else {
          await this.dbService.createUser({ nombre, rol, usuario, password, activo: true });
          this.toast.show(`Usuario ${nombre} (${rol}) creado.`, "success");
        }
        this.resetAdminUserForm();
      } catch (err) {
        this.toast.show("Error al guardar usuario.", "error");
      }
    });

    this.bind("btn-cancel-edit-user", "click", () => this.resetAdminUserForm());
  }

  resetAdminUserForm() {
    document.getElementById("admin-user-id").value = "";
    document.getElementById("admin-user-nombre").value = "";
    document.getElementById("admin-user-rol").value = "LOGISTICA";
    document.getElementById("admin-user-username").value = "";
    document.getElementById("admin-user-password").value = "";
    document.getElementById("admin-form-title").textContent = "Registrar / Editar Personal";
    document.getElementById("btn-cancel-edit-user").classList.add("hidden");
  }

  switchTab(tabName) {
    if (tabName === "admin" && this.currentUser?.rol !== "ADMIN") return;
    this.activeTab = tabName;

    if (tabName === "historial" || tabName === "admin") {
      this.ensureHistoricalLoaded();
    }

    document.querySelectorAll(".nav-tab-btn").forEach((btn) => {
      const isSelected = btn.dataset.tab === tabName;
      if (btn.dataset.tab === "admin") {
        btn.className = `nav-tab-btn inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold whitespace-nowrap transition border border-amber-500/30 ${
          isSelected ? "bg-amber-500 text-slate-950 shadow-md" : "text-amber-300 hover:bg-slate-800"
        }`;
      } else {
        btn.className = `nav-tab-btn inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold whitespace-nowrap transition ${
          isSelected ? "bg-blue-600 text-white shadow-md" : "text-slate-300 hover:bg-slate-800 hover:text-white"
        }`;
      }
    });

    ["general", "recepcion", "soporte", "historial", "admin"].forEach((view) => {
      const el = document.getElementById(`view-${view}`);
      if (el) el.classList.toggle("hidden", view !== tabName);
    });

    const controlBar = document.getElementById("daily-control-bar");
    if (controlBar) {
      controlBar.classList.toggle("hidden", tabName !== "general" && tabName !== "soporte");
    }

    if (tabName === "recepcion") {
      setTimeout(() => document.getElementById("rec-serie")?.focus(), 100);
    }
    this.refreshUI();
  }

  getFilteredGlobalRecords() {
    const sourceList = this.historicalListenerActive ? this.allHistoricalRecords : this.dailyRecords;
    const searchEl = document.getElementById("global-search");
    if (!searchEl) return sourceList;

    const q = searchEl.value.trim().toLowerCase().replace(/^#/, "");
    const dateFilter = document.getElementById("global-date").value;
    const statusFilter = document.getElementById("global-status").value;
    const resFilter = document.getElementById("global-resolution").value;

    const hasFilters = q || dateFilter || statusFilter !== "TODOS" || resFilter !== "TODAS";
    const clearBtn = document.getElementById("btn-clear-global-filters");
    if (clearBtn) clearBtn.classList.toggle("hidden", !hasFilters);

    return sourceList
      .filter((item) => {
        if (dateFilter && item.fecha !== dateFilter) return false;
        if (statusFilter !== "TODOS" && item.estado !== statusFilter) return false;
        if (resFilter !== "TODAS" && item.resolucion !== resFilter) return false;
        if (!q) return true;

        return (
          String(item.numeroDia || "") === q ||
          (item.serieEquipo || "").toLowerCase().includes(q) ||
          (item.identificacionBeneficiario || "").toLowerCase().includes(q) ||
          (item.nombreBeneficiario || "").toLowerCase().includes(q) ||
          (item.codigoCE || "").toLowerCase().includes(q) ||
          (item.nombreCE || "").toLowerCase().includes(q) ||
          (item.tipoAtencion || "").toLowerCase().includes(q) ||
          (item.tecnicoRecepcion || "").toLowerCase().includes(q) ||
          (item.tecnicoReparacion || "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.fecha !== b.fecha) return (b.fecha || "").localeCompare(a.fecha || "");
        return (b.numeroDia || 0) - (a.numeroDia || 0);
      });
  }

  refreshUI() {
    const nowTimestamp = Date.now();
    const isAdmin = this.currentUser?.rol === "ADMIN";

    const sortedDaily = [...this.dailyRecords].sort((a, b) => (b.numeroDia || 0) - (a.numeroDia || 0));

    const q = this.dailySearchQuery.trim().toLowerCase().replace(/^#/, "");
    const filteredDaily = !q
      ? sortedDaily
      : sortedDaily.filter(
          (item) =>
            String(item.numeroDia || "") === q ||
            (item.serieEquipo || "").toLowerCase().includes(q) ||
            (item.identificacionBeneficiario || "").toLowerCase().includes(q) ||
            (item.nombreBeneficiario || "").toLowerCase().includes(q) ||
            (item.codigoCE || "").toLowerCase().includes(q) ||
            (item.nombreCE || "").toLowerCase().includes(q) ||
            (item.tipoAtencion || "").toLowerCase().includes(q) ||
            (item.nombreResponsable || "").toLowerCase().includes(q) ||
            (item.tecnicoRecepcion || "").toLowerCase().includes(q) ||
            (item.tecnicoTicket || "").toLowerCase().includes(q) ||
            (item.tecnicoReparacion || "").toLowerCase().includes(q)
        );

    this.ui.updateDailyHeader(this.selectedDate, filteredDaily.length, sortedDaily.length);
    this.ui.renderGeneralDashboard(this.selectedDate, sortedDaily, filteredDaily, this.dailySearchQuery, nowTimestamp, isAdmin);
    this.ui.renderSupportBoard(this.selectedDate, filteredDaily, nowTimestamp, this.currentUser);

    const historyCount = this.historicalListenerActive ? this.allHistoricalRecords.length : sortedDaily.length;
    this.ui.renderGlobalHistory(historyCount, this.getFilteredGlobalRecords(), isAdmin);

    if (isAdmin && this.adminViewLoaded) {
      this.ui.renderAdminPanel(this.usersList, this.allHistoricalRecords);
    }

    if (window.lucide) window.lucide.createIcons();
  }

  async handleReceptionSubmit(e) {
    e.preventDefault();
    if (!this.currentUser) return;

    const codigoCE = document.getElementById("rec-codigo-ce").value.trim();
    if (!/^\d{5}$/.test(codigoCE)) {
      this.toast.show("El Código del CE debe tener exactamente 5 dígitos numéricos.", "error");
      return;
    }

    const submitBtn = document.getElementById("btn-submit-recepcion");
    if (submitBtn) submitBtn.disabled = true;

    const fecha = document.getElementById("rec-fecha").value;
    const horaRecepcion = document.getElementById("rec-hora").value || getCurrentTimeString();
    const serieEquipo = document.getElementById("rec-serie").value.trim().toUpperCase();
    const tipoAtencion = document.getElementById("rec-tipo-atencion").value.trim() || "Atención Regular";
    const isSdp = tipoAtencion.toLowerCase().includes("sdp");
    const numeroSdp = isSdp ? (document.getElementById("rec-numero-sdp")?.value.trim().toUpperCase() || "") : "";

    if (isSdp && !numeroSdp) {
      this.toast.show("Debes ingresar el Número / ID de SDP para este tipo de atención.", "error");
      if (submitBtn) submitBtn.disabled = false;
      document.getElementById("rec-numero-sdp")?.focus();
      return;
    }

    const newRecord = {
      fecha,
      tipoAtencion,
      numeroSdp,
      tipoBeneficiario: this.tipoBeneficiario,
      identificacionBeneficiario: document.getElementById("rec-id-beneficiario").value.trim(),
      nombreBeneficiario: document.getElementById("rec-nombre-beneficiario").value.trim(),
      serieEquipo,
      celular: document.getElementById("rec-celular").value.trim(),
      duiResponsable: document.getElementById("rec-dui-responsable").value.trim(),
      nombreResponsable: document.getElementById("rec-nombre-responsable").value.trim(),
      codigoCE,
      nombreCE: document.getElementById("rec-nombre-ce").value.trim(),
      grado: document.getElementById("rec-grado").value,
      danoReportado: document.getElementById("rec-dano").value.trim(),
      traeCargador: this.traeCargador,
      tecnicoRecepcion: this.currentUser.nombre,
      tecnicoTicket: document.getElementById("rec-tecnico-ticket").value,
      creadoPorUsuario: this.currentUser.usuario,
      creadoPorNombre: this.currentUser.nombre,
      horaRecepcion,
      recepcionTimestamp: buildLocalTimestamp(fecha, horaRecepcion),
      estado: "En espera",
      tecnicoReparacion: "",
      horaInicioReparacion: null,
      inicioReparacionTimestamp: null,
      tiempoEsperaMinutos: null,
      horaFinReparacion: null,
      horaFinalizacionProceso: null,
      finReparacionTimestamp: null,
      tiempoReparacionMinutos: null,
      resolucion: "",
      piezasDanadas: [],
      notaTecnica: "",
      historialCorrecciones: [],
      createdAt: Date.now()
    };

    try {
      const { numeroDia } = await this.dbService.createRecordWithAtomicNumber(newRecord);
      this.changeSelectedDate(fecha);

      const banner = document.getElementById("last-ticket-banner");
      if (banner) {
        document.getElementById("last-ticket-badge").textContent = `#${numeroDia}`;
        document.getElementById("last-ticket-text").textContent = `¡ETIQUETA #${numeroDia} ASIGNADA! — Equipo ${serieEquipo}`;
        banner.classList.remove("hidden");
      }

      this.toast.show(`¡Etiqueta #${numeroDia} asignada al equipo ${serieEquipo}!`, "success");

      this.manualTimeEdited = false;
      document.getElementById("rec-hora").value = getCurrentTimeString();
      document.getElementById("rec-serie").value = "";
      document.getElementById("rec-ce-autocomplete").value = "";
      document.getElementById("rec-id-beneficiario").value = "";
      document.getElementById("rec-nombre-beneficiario").value = "";
      document.getElementById("rec-celular").value = "";
      document.getElementById("rec-dui-responsable").value = "";
      document.getElementById("rec-nombre-responsable").value = "";
      document.getElementById("rec-dano").value = "";
      const sdpInput = document.getElementById("rec-numero-sdp");
      if (sdpInput) sdpInput.value = "";
      this.toggleSdpField();
      document.getElementById("rec-serie").focus();
    } catch (err) {
      console.error(err);
      this.toast.show("Error al guardar en Firestore. Verifica reglas de contadores_diarios.", "error");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async grabEquipmentDirectly(record) {
    if (!this.currentUser) return;
    const tech = this.currentUser.nombre;
    const now = Date.now();
    const horaInicio = getCurrentTimeString();
    const baseRec = record.recepcionTimestamp || buildLocalTimestamp(record.fecha, record.horaRecepcion);
    const esperaMin = Math.max(0, Math.round((now - baseRec) / 60000));

    try {
      await this.dbService.updateRecord(record.id, {
        estado: "En reparación",
        tecnicoReparacion: tech,
        horaInicioReparacion: horaInicio,
        inicioReparacionTimestamp: now,
        tiempoEsperaMinutos: esperaMin
      });
      this.toast.show(`Equipo #${record.numeroDia || ""} (${record.serieEquipo}) asignado a ${tech} a las ${horaInicio}.`, "info");
    } catch (err) {
      this.toast.show("No se pudo asignar el equipo.", "error");
    }
  }

  openOtherTechConfirmModal(record) {
    this.activeRecordForModal = record;
    const textEl = document.getElementById("other-tech-warning-text");
    if (textEl) {
      textEl.innerHTML = `
        El equipo <strong class="font-mono">#${record.numeroDia || "—"} (${record.serieEquipo})</strong> está siendo reparado actualmente por 
        <strong class="text-blue-900">${record.tecnicoReparacion}</strong>.<br><br>
        ¿Estás seguro de que deseas finalizar esta reparación en su lugar?
      `;
    }
    document.getElementById("modal-confirm-other-tech").classList.remove("hidden");
  }

  openFinishModal(record) {
    this.activeRecordForModal = record;
    this.selectedResolution = "Reparación en sede";
    this.selectedDamagedParts = [];
    document.getElementById("finish-nota").value = "";
    document.getElementById("finish-info-box").innerHTML = `
      <div><span class="text-slate-500 block">Etiqueta / Serie:</span><strong class="font-mono text-sm">#${record.numeroDia || "—"} • ${record.serieEquipo}</strong></div>
      <div class="text-right"><span class="text-slate-500 block">Técnico Reparador:</span><strong class="text-blue-800">${record.tecnicoReparacion}</strong></div>
    `;

    const container = document.getElementById("finish-resolutions-container");
    const renderOptions = () => {
      container.innerHTML = OPCIONES_RESOLUCION.map((op) => {
        const isSelected = this.selectedResolution === op.id;
        return `
          <button type="button" data-res="${op.id}" class="res-option-btn w-full text-left p-3.5 rounded-xl border-2 transition ${
            isSelected ? op.colorCard : "border-slate-200 bg-white hover:bg-slate-50"
          }">
            <p class="text-sm font-bold text-slate-900">${op.titulo}</p>
            <p class="text-xs text-slate-600 mt-0.5">${op.descripcion}</p>
          </button>
        `;
      }).join("");

      container.querySelectorAll(".res-option-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.selectedResolution = btn.dataset.res;
          renderOptions();
        });
      });
    };

    renderOptions();
    this.renderFinishPartsSelector();
    document.getElementById("modal-finish").classList.remove("hidden");
  }

  async confirmFinishRepair() {
    if (!this.activeRecordForModal) return;
    const record = this.activeRecordForModal;
    const now = Date.now();
    const horaFin = getCurrentTimeString();
    const baseIni = record.inicioReparacionTimestamp || now;
    const reparacionMin = Math.max(0, Math.round((now - baseIni) / 60000));

    try {
      await this.dbService.updateRecord(record.id, {
        estado: "Finalizado",
        resolucion: this.selectedResolution,
        piezasDanadas: [...this.selectedDamagedParts],
        notaTecnica: document.getElementById("finish-nota").value.trim(),
        finalizadoPorNombre: this.currentUser?.nombre || record.tecnicoReparacion,
        horaFinReparacion: horaFin,
        horaFinalizacionProceso: horaFin,
        finReparacionTimestamp: now,
        tiempoReparacionMinutos: reparacionMin
      });
      this.toast.show(`Equipo #${record.numeroDia || ""} solventado (${this.selectedResolution}) a las ${horaFin}.`, "success");
      this.closeModal("modal-finish");
    } catch (err) {
      this.toast.show("Error al guardar la finalización.", "error");
    }
  }

  openEditRecordModal(record) {
    this.activeRecordForModal = record;
    document.getElementById("edit-rec-numero-sdp").value = record.numeroSdp || "";
    document.getElementById("edit-rec-id").value = record.id;
    document.getElementById("edit-rec-fecha").value = record.fecha;
    document.getElementById("edit-rec-serie").value = record.serieEquipo;
    document.getElementById("edit-rec-cargador").value = String(Boolean(record.traeCargador));
    document.getElementById("edit-rec-codigo-ce").value = record.codigoCE;
    document.getElementById("edit-rec-nombre-ce").value = record.nombreCE;
    document.getElementById("edit-rec-tipo-ben").value = record.tipoBeneficiario || "Estudiante";
    document.getElementById("edit-rec-id-ben").value = record.identificacionBeneficiario;
    document.getElementById("edit-rec-nombre-ben").value = record.nombreBeneficiario;
    document.getElementById("edit-rec-grado").value = record.grado;
    document.getElementById("edit-rec-celular").value = record.celular || "";
    document.getElementById("edit-rec-dui-resp").value = record.duiResponsable || "";
    document.getElementById("edit-rec-nombre-resp").value = record.nombreResponsable || "";
    document.getElementById("edit-rec-tipo-atencion").value = record.tipoAtencion || "Atención Regular";
    document.getElementById("edit-rec-dano").value = record.danoReportado;
    document.getElementById("edit-rec-tec-rec").value = record.tecnicoRecepcion;
    document.getElementById("edit-rec-tec-tkt").value = record.tecnicoTicket;
    document.getElementById("edit-rec-tec-rep").value = record.tecnicoReparacion || "";
    document.getElementById("edit-rec-estado").value = record.estado;
    document.getElementById("edit-rec-resolucion").value = record.resolucion || "";
    document.getElementById("edit-rec-motivo").value = "";

    document.getElementById("modal-edit-record").classList.remove("hidden");
  }

  async confirmAdminEditRecord(e) {
    e.preventDefault();
    if (!this.activeRecordForModal || this.currentUser?.rol !== "ADMIN") return;

    const oldRec = this.activeRecordForModal;
    const motivoInput = document.getElementById("edit-rec-motivo").value.trim();
    const motivo = motivoInput || "Modificación administrativa directa";

    const resumenAnterior = `#${oldRec.numeroDia || "—"} | Serie: ${oldRec.serieEquipo} | Atención: ${oldRec.tipoAtencion || "Atención Regular"} | CE: ${oldRec.codigoCE} | Beneficiario: ${oldRec.nombreBeneficiario}`;

    const nuevaCorreccion = {
      fechaHora: `${getLocalDateString(0)} ${getCurrentTimeString()}`,
      adminNombre: this.currentUser.nombre,
      adminUsuario: this.currentUser.usuario,
      motivo,
      resumenAnterior
    };

    const historialPrevio = Array.isArray(oldRec.historialCorrecciones) ? oldRec.historialCorrecciones : [];

    const updatedFields = {
      fecha: document.getElementById("edit-rec-fecha").value,
      numeroSdp: document.getElementById("edit-rec-numero-sdp").value.trim().toUpperCase(),
      serieEquipo: document.getElementById("edit-rec-serie").value.trim().toUpperCase(),
      traeCargador: document.getElementById("edit-rec-cargador").value === "true",
      codigoCE: document.getElementById("edit-rec-codigo-ce").value.trim(),
      nombreCE: document.getElementById("edit-rec-nombre-ce").value.trim(),
      tipoBeneficiario: document.getElementById("edit-rec-tipo-ben").value,
      identificacionBeneficiario: document.getElementById("edit-rec-id-ben").value.trim(),
      nombreBeneficiario: document.getElementById("edit-rec-nombre-ben").value.trim(),
      grado: document.getElementById("edit-rec-grado").value,
      celular: document.getElementById("edit-rec-celular").value.trim(),
      duiResponsable: document.getElementById("edit-rec-dui-resp").value.trim(),
      nombreResponsable: document.getElementById("edit-rec-nombre-resp").value.trim(),
      tipoAtencion: document.getElementById("edit-rec-tipo-atencion").value.trim() || "Atención Regular",
      danoReportado: document.getElementById("edit-rec-dano").value.trim(),
      tecnicoRecepcion: document.getElementById("edit-rec-tec-rec").value,
      tecnicoTicket: document.getElementById("edit-rec-tec-tkt").value,
      tecnicoReparacion: document.getElementById("edit-rec-tec-rep").value,
      estado: document.getElementById("edit-rec-estado").value,
      resolucion: document.getElementById("edit-rec-resolucion").value,
      historialCorrecciones: [...historialPrevio, nuevaCorreccion]
    };

    try {
      await this.dbService.updateRecord(oldRec.id, updatedFields);
      this.toast.show("Registro actualizado correctamente.", "success");
      this.closeModal("modal-edit-record");
    } catch (err) {
      this.toast.show("Error al guardar la modificación.", "error");
    }
  }

  openDetailModal(record) {
    this.ui.renderDetailModal(record);
    document.getElementById("modal-detail").classList.remove("hidden");
  }

  openDeleteModal(record) {
    this.activeRecordForModal = record;
    document.getElementById("delete-info-text").innerHTML = `Estás por eliminar el equipo <strong class="font-mono">#${record.numeroDia || "—"} (${record.serieEquipo})</strong> perteneciente a <strong>${record.nombreBeneficiario}</strong> (${record.fecha}).`;
    document.getElementById("modal-delete").classList.remove("hidden");
  }

  async confirmDeleteRecord() {
    if (!this.activeRecordForModal || this.currentUser?.rol !== "ADMIN") return;
    const recordToDelete = this.activeRecordForModal;

    try {
      const { counterReset } = await this.dbService.deleteRecord(recordToDelete.id, recordToDelete.fecha);
      const msg = counterReset
        ? `Registro #${recordToDelete.numeroDia || ""} eliminado. La fecha quedó vacía y el correlativo volvió a #1.`
        : `Registro #${recordToDelete.numeroDia || ""} eliminado (los correlativos existentes se mantienen).`;

      this.toast.show(msg, "success");
      this.closeModal("modal-delete");
    } catch (err) {
      this.toast.show("No se pudo eliminar el registro.", "error");
    }
  }

  closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.classList.add("hidden");
    this.activeRecordForModal = null;
  }
}

window.addEventListener("DOMContentLoaded", () => {
  const app = new SoporteTIApp();
  app.init();
});