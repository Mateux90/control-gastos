"use strict";

// =====================================================================
// Utilidades
// =====================================================================
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => document.querySelectorAll(selector);

/** Escapa texto antes de meterlo en HTML (evita inyección de código). */
function escaparHTML(texto) {
  return String(texto ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function mostrarPantalla(id) {
  $$(".pantalla").forEach((p) => { p.hidden = p.id !== id; });
}

/** Muestra un mensaje en un <p class="mensaje">. tipo: "error" | "ok". */
function mensaje(el, texto, tipo = "error") {
  el.textContent = texto || "";
  el.className = "mensaje " + tipo;
  el.hidden = !texto;
}

/** Desactiva un botón mientras se espera a Supabase. */
async function conBotonOcupado(boton, tarea) {
  boton.disabled = true;
  try { return await tarea(); } finally { boton.disabled = false; }
}

/** Botón que envió el formulario (con respaldo para celulares antiguos). */
const botonEnvio = (ev) => ev.submitter || ev.target.querySelector('[type="submit"]');

/** Iniciales: primer nombre + primer apellido ("Rosa Zaqui Rivera" -> "RZ"). */
const iniciales = (nombre) => {
  const p = String(nombre || "").split(/[\s@]+/).filter(Boolean);
  const apellido = p.length >= 4 ? p[p.length - 2] : p[1];
  return ((p[0]?.[0] || "") + (apellido?.[0] || "")).toUpperCase() || "?";
};

const emailValido = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

const NOMBRES_ROL = { admin: "Administrador", editor: "Editor", lector: "Solo lectura" };

/** Traduce los errores más comunes de Supabase. */
function traducirError(error) {
  const m = (error && error.message) || String(error);
  if (/Invalid login credentials/i.test(m)) return "Correo o contraseña incorrectos.";
  if (/Email not confirmed/i.test(m)) return "Primero confirma tu correo (revisa tu bandeja de entrada o spam).";
  if (/already registered/i.test(m)) return "Ese correo ya tiene una cuenta. Usa «Entrar».";
  if (/Password should be/i.test(m)) return "La contraseña debe tener al menos 6 caracteres.";
  if (/rate limit|too many/i.test(m)) return "Demasiados intentos. Espera unos minutos.";
  if (/Failed to fetch|NetworkError/i.test(m)) return "Sin conexión. Revisa tu internet.";
  return m;
}

// =====================================================================
// Estado y conexión
// =====================================================================
const estado = {
  usuario: null,   // usuario de Supabase Auth
  hogar: null,     // { id, nombre, moneda }
  rol: null,       // "admin" | "editor" | "lector"
  recuperando: false,
  mes: primerDiaDelMes(new Date()),                       // mes que se está viendo
  moneda: localStorage.getItem("moneda") === "USD" ? "USD" : "PEN",
  movimientos: [],     // movimientos del mes
  pendientes: [],      // pagos sin pagar del mes
  pagosMes: [],        // todos los pagos del mes (pagados y pendientes)
  fijos: [],           // plantillas de gastos fijos
  editandoFijo: null,  // id del gasto fijo que se edita
  deudas: [],
  editandoDeuda: null,
  diaElegido: null,    // día tocado en el calendario (AAAA-MM-DD)
  presupuestos: [],
  metas: [],
  editandoPres: null,  // categoría del presupuesto que se edita
  editandoMeta: null,
  alertasAbiertas: false, // ¿se ven todas las alertas de presupuesto?
  persona: "",            // filtro "Ver lo registrado por" ("" = todo el hogar)
  grupoAbierto: { pendientes: true, pagados: false }, // grupos de "Pagos del mes"
  nombres: {},         // user_id -> nombre (para "Registró: ...")
  miNombre: "",
  filtro: "todos",
  editando: null,      // id del movimiento que se edita
  tipoMov: "egreso",
};

// =====================================================================
// Fechas y dinero
// =====================================================================
function primerDiaDelMes(fecha) {
  return new Date(fecha.getFullYear(), fecha.getMonth(), 1);
}

/** Fecha local en formato AAAA-MM-DD (el que usa Supabase y <input type="date">). */
function aISO(fecha) {
  const m = String(fecha.getMonth() + 1).padStart(2, "0");
  const d = String(fecha.getDate()).padStart(2, "0");
  return `${fecha.getFullYear()}-${m}-${d}`;
}

function rangoMes() {
  const desde = estado.mes;
  const hasta = new Date(desde.getFullYear(), desde.getMonth() + 1, 1);
  return { desde: aISO(desde), hasta: aISO(hasta) };
}

function fechaValida(texto) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const [a, m, d] = texto.split("-").map(Number);
  const f = new Date(a, m - 1, d);
  return f.getFullYear() === a && f.getMonth() === m - 1 && f.getDate() === d && a >= 2000 && a <= 2100;
}

function fechaCorta(texto) {
  const [a, m, d] = texto.split("-").map(Number);
  return new Date(a, m - 1, d).toLocaleDateString("es-PE", { weekday: "short", day: "numeric", month: "short" });
}

const formatos = {
  PEN: new Intl.NumberFormat("es-PE", { style: "currency", currency: "PEN", currencyDisplay: "narrowSymbol" }),
  USD: new Intl.NumberFormat("es-PE", { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" }),
};
const dinero = (monto, moneda = estado.moneda) => formatos[moneda].format(Number(monto) || 0);

const cfg = window.APP_CONFIG || {};
const configurado =
  !!cfg.SUPABASE_URL && !cfg.SUPABASE_URL.includes("TU-PROYECTO") &&
  !!cfg.SUPABASE_ANON_KEY && !cfg.SUPABASE_ANON_KEY.includes("TU-CLAVE");

let sb = null; // cliente de Supabase

function iniciar() {
  if (!configurado || !window.supabase) {
    mostrarPantalla("pantalla-config");
    return;
  }
  sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  conectarEventos();

  // Se dispara al cargar la página y cada vez que alguien entra o sale.
  sb.auth.onAuthStateChange((evento, sesion) => {
    if (evento === "PASSWORD_RECOVERY") {
      estado.recuperando = true;
      mostrarPantalla("pantalla-clave");
      return;
    }
    // setTimeout: Supabase recomienda no esperar otras llamadas dentro de este callback.
    setTimeout(() => manejarSesion(sesion), 0);
  });
}

async function manejarSesion(sesion) {
  if (estado.recuperando) return;

  if (!sesion) {
    estado.usuario = estado.hogar = estado.rol = null;
    delete document.body.dataset.rol;
    mostrarPantallaSinSesion();
    return;
  }
  if (location.hash === "#registro") history.replaceState(null, "", location.pathname);
  // Evita recargar todo cuando solo se renueva el token.
  if (estado.usuario && estado.usuario.id === sesion.user.id && estado.hogar) return;

  estado.usuario = sesion.user;
  await cargarHogar();
}

// =====================================================================
// Pantallas sin sesión: iniciar sesión / crear cuenta
// =====================================================================
function mostrarPantallaSinSesion() {
  if (location.hash === "#registro") {
    // Pasa el correo escrito en el login a la pantalla de registro.
    if (!$("#reg-email").value) $("#reg-email").value = $("#login-email").value.trim();
    $("#form-registro").hidden = false;
    $("#registro-listo").hidden = true;
    mensaje($("#reg-mensaje"), "");
    mostrarPantalla("pantalla-registro");
    $("#reg-email").focus();
  } else {
    mostrarPantalla("pantalla-login");
  }
}

const CLAVES_COMUNES = [
  "12345678", "123456789", "1234567890", "password", "contraseña", "contrasena", "qwerty123",
  "11111111", "00000000", "abc12345", "iloveyou", "peru1234", "lima1234", "password1", "admin123",
];

/** Evalúa qué tan segura es una contraseña. nivel: 0 (vacía) a 4 (muy segura). */
function evaluarClave(clave, email = "") {
  const reqs = {
    largo: clave.length >= 8,
    mayus: /[A-ZÁÉÍÓÚÑ]/.test(clave),
    minus: /[a-záéíóúñ]/.test(clave),
    numero: /\d/.test(clave),
    simbolo: /[^A-Za-z0-9ÁÉÍÓÚÑáéíóúñ\s]/.test(clave),
  };
  if (!clave) return { nivel: 0, texto: "Escribe una contraseña", reqs };

  const usuario = email.split("@")[0].toLowerCase();
  const minus = clave.toLowerCase();
  if (CLAVES_COMUNES.includes(minus) || (usuario.length >= 4 && minus.includes(usuario))) {
    return { nivel: 1, texto: "Muy fácil de adivinar (es común o usa tu correo)", reqs };
  }
  if (/^(.)\1+$/.test(clave)) return { nivel: 1, texto: "Muy fácil de adivinar (caracteres repetidos)", reqs };

  const tipos = [reqs.mayus, reqs.minus, reqs.numero, reqs.simbolo].filter(Boolean).length;
  if (!reqs.largo) return { nivel: 1, texto: "Débil: usa al menos 8 caracteres", reqs };
  // Supabase exige letras y números: sin eso no puede pasar de "Regular".
  if (!reqs.numero || !(reqs.mayus || reqs.minus)) {
    return { nivel: 2, texto: "Regular: debe tener letras y al menos un número", reqs };
  }
  if (tipos <= 2) return { nivel: 2, texto: "Regular: mezcla mayúsculas, números o símbolos", reqs };
  if (tipos === 3 && clave.length < 12) return { nivel: 3, texto: "Buena", reqs };
  return { nivel: 4, texto: "Muy segura", reqs };
}

function actualizarMedidor(medidor) {
  const clave = document.getElementById(medidor.dataset.medidor).value;
  const email = medidor.dataset.medidor === "reg-clave" ? $("#reg-email").value : "";
  const r = evaluarClave(clave, email);
  medidor.dataset.nivel = r.nivel;
  medidor.querySelector(".medidor-texto").textContent = r.nivel ? "Seguridad: " + r.texto : r.texto;
  medidor.querySelectorAll("[data-req]").forEach((li) => li.classList.toggle("ok", r.reqs[li.dataset.req]));
}

function actualizarCoincide(aviso, a, b) {
  if (!b) { aviso.textContent = ""; aviso.className = "coincide"; return; }
  const igual = a === b;
  aviso.textContent = igual ? "✓ Las contraseñas coinciden" : "✗ Las contraseñas no coinciden";
  aviso.className = "coincide " + (igual ? "ok" : "mal");
}

/** Devuelve un mensaje si la contraseña no sirve, o "" si está bien. */
function problemaClave(clave, clave2, email) {
  const r = evaluarClave(clave, email);
  if (!clave) return "Escribe una contraseña.";
  if (clave.length < 8) return "La contraseña debe tener al menos 8 caracteres.";
  if (!r.reqs.numero || !(r.reqs.mayus || r.reqs.minus)) return "La contraseña debe tener letras y al menos un número.";
  if (r.nivel < 3) return "La contraseña no es lo bastante segura. Usa 8 o más caracteres y combina mayúsculas, minúsculas, números o símbolos.";
  if (clave !== clave2) return "Las contraseñas no coinciden.";
  return "";
}

async function cargarHogar() {
  const { data, error } = await sb
    .from("miembros")
    .select("rol, nombre, hogar:hogares(id, nombre, moneda)")
    .eq("user_id", estado.usuario.id)
    .limit(1)
    .maybeSingle();

  if (error || !data || !data.hogar) {
    $("#hogar-mi-email").textContent = estado.usuario.email;
    mensaje($("#hogar-mensaje"), error ? traducirError(error) : "");
    mostrarPantalla("pantalla-hogar");
    return false;
  }

  estado.hogar = data.hogar;
  estado.rol = data.rol;
  estado.miNombre = data.nombre || "";

  // Sin nombre guardado: usar el de la cuenta (si se registró con nombre) o pedirlo.
  if (!estado.miNombre) {
    const deCuenta = (estado.usuario.user_metadata?.nombre_completo || "").trim();
    if (deCuenta && !(await sb.rpc("guardar_mi_nombre", { p_nombre: deCuenta })).error) {
      estado.miNombre = deCuenta;
    } else {
      abrirPantallaNombre(false);
      return true;
    }
  }
  mostrarApp();
  return true;
}

// =====================================================================
// Nombre y apellidos
// =====================================================================
/** "maría  elena" -> "María Elena" (respeta tildes y guiones). */
function ponerMayusculas(texto) {
  return texto.trim().replace(/\s+/g, " ").toLocaleLowerCase("es-PE")
    .replace(/(^|[\s'-])(\p{L})/gu, (_, sep, letra) => sep + letra.toLocaleUpperCase("es-PE"));
}

const PATRON_NOMBRE = /^[\p{L}][\p{L}' -]{1,59}$/u;

/** Valida nombres y apellidos. Devuelve { nombres, apellidos } o { error }. */
function leerNombre(nombresTxt, apellidosTxt) {
  const nombres = ponerMayusculas(nombresTxt);
  const apellidos = ponerMayusculas(apellidosTxt);
  if (!PATRON_NOMBRE.test(nombres)) return { error: "Escribe tus nombres (solo letras, mínimo 2)." };
  if (!PATRON_NOMBRE.test(apellidos)) return { error: "Escribe tus apellidos (solo letras, mínimo 2)." };
  return { nombres, apellidos };
}

/** Pantalla para completar (obligatorio) o cambiar (con Cancelar) el nombre. */
function abrirPantallaNombre(esCambio) {
  const meta = estado.usuario.user_metadata || {};
  $("#nom-nombres").value = meta.nombres || (esCambio ? estado.miNombre : "");
  $("#nom-apellidos").value = meta.apellidos || "";
  $("#nombre-titulo").textContent = esCambio ? "Cambiar mi nombre" : "¿Cómo te llamas?";
  $("#btn-cancelar-nombre").hidden = !esCambio;
  mensaje($("#nombre-mensaje"), "");
  mostrarPantalla("pantalla-nombre");
  $("#nom-nombres").focus();
}

async function guardarNombre(ev) {
  ev.preventDefault();
  const msg = $("#nombre-mensaje");
  const r = leerNombre($("#nom-nombres").value, $("#nom-apellidos").value);
  if (r.error) return mensaje(msg, r.error);
  const completo = `${r.nombres} ${r.apellidos}`;

  await conBotonOcupado(botonEnvio(ev), async () => {
    const { data, error } = await sb.auth.updateUser({
      data: { nombres: r.nombres, apellidos: r.apellidos, nombre_completo: completo },
    });
    if (error) return mensaje(msg, traducirError(error));
    const { error: err2 } = await sb.rpc("guardar_mi_nombre", { p_nombre: completo });
    if (err2) return mensaje(msg, traducirError(err2));
    estado.usuario = data.user;
    estado.miNombre = completo;
    mostrarApp();
  });
}

// =====================================================================
// Pantalla principal
// =====================================================================
function mostrarApp() {
  document.body.dataset.rol = estado.rol; // el CSS oculta botones según el rol
  $("#app-hogar-nombre").textContent = estado.hogar.nombre;
  $("#app-rol").textContent = NOMBRES_ROL[estado.rol] || estado.rol;
  $("#cuenta-email").textContent = estado.usuario.email;
  $("#cuenta-nombre").textContent = estado.miNombre || "—";
  // Mi avatar en la cabecera (computadora)
  const nombre = estado.miNombre || estado.usuario.email;
  $("#cab-iniciales").textContent = iniciales(nombre);
  $("#cab-iniciales").title = `${nombre} · ${NOMBRES_ROL[estado.rol] || estado.rol}`;
  $("#cuenta-rol").textContent = NOMBRES_ROL[estado.rol] || estado.rol;
  $("#sel-moneda").value = estado.moneda;
  cambiarTab("resumen");
  mostrarPantalla("pantalla-app");
  cargarMiembros().then(cargarDatosMes);
  cargarFijos();
  cargarDeudas();
  cargarPresupuestos();
  cargarMetas();
  tutorialPrimeraVez();
}

const menosMovimiento = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Oculta un bloque con un fundido corto (en vez de desaparecer de golpe). */
function ocultarSuave(el) {
  if (!el || el.hidden) return;
  if (menosMovimiento()) { el.hidden = true; return; }
  let listo = false;
  const fin = () => {
    if (listo) return;
    listo = true;
    if (!el.classList.contains("saliendo")) return; // se volvió a abrir mientras se cerraba
    el.hidden = true;
    el.classList.remove("saliendo");
  };
  el.classList.remove("entrando");
  el.classList.add("saliendo");
  el.addEventListener("animationend", fin, { once: true });
  setTimeout(fin, 260); // por si el navegador no avisa del fin
}

/** Alto real de la cabecera fija (para que no tape lo que se muestra). */
const altoCabecera = () => Math.round($(".cabecera")?.getBoundingClientRect().height || 0);

/** Desplaza la página para que el elemento quede justo debajo de la cabecera. */
function irA(el) {
  if (!el) return;
  const y = el.getBoundingClientRect().top + window.scrollY - altoCabecera() - 12;
  window.scrollTo({ top: Math.max(0, y), behavior: menosMovimiento() ? "auto" : "smooth" });
}

/** Lleva a un formulario recién abierto. El de Registro en computadora está fijo arriba: basta subir. */
function irAlFormulario(form) {
  if (form.id === "form-mov" && esEscritorio()) {
    form.scrollTop = 0;
    window.scrollTo({ top: 0, behavior: menosMovimiento() ? "auto" : "smooth" });
    return;
  }
  irA(form); // medir ya fuerza el cálculo con el formulario visible
}

/**
 * Pregunta "¿Seguro?" ahí mismo, debajo de lo que se tocó (en vez de la ventana del navegador).
 * Devuelve una promesa: true si se confirma, false si se cancela.
 */
let confirmacionAbierta = null;
function confirmarAqui(boton, texto, textoSi = "Sí") {
  confirmacionAbierta?.(false); // solo una pregunta a la vez

  return new Promise((resolver) => {
    const fila = boton.closest("tr, li, .alerta-fila, .tarjeta") || boton.parentElement;
    const caja = document.createElement(fila.tagName === "TR" ? "tr" : "div");
    caja.className = "confirmar-aqui";
    caja.setAttribute("role", "alertdialog");
    caja.setAttribute("aria-label", texto);
    const contenido = `
      <span class="ca-texto"><span aria-hidden="true">⚠️</span> ${escaparHTML(texto)}</span>
      <span class="ca-botones">
        <button type="button" class="ca-no">Cancelar</button>
        <button type="button" class="ca-si">${escaparHTML(textoSi)}</button>
      </span>`;
    caja.innerHTML = fila.tagName === "TR"
      ? `<td colspan="${fila.children.length}"><div class="ca-interior">${contenido}</div></td>`
      : `<div class="ca-interior">${contenido}</div>`;

    if (fila.tagName === "TR") fila.after(caja); else fila.appendChild(caja);
    fila.classList.add("confirmando");

    const cerrar = (respuesta) => {
      if (confirmacionAbierta !== cerrar) return;
      confirmacionAbierta = null;
      document.removeEventListener("keydown", alTeclado);
      fila.classList.remove("confirmando");
      caja.classList.add("saliendo");
      setTimeout(() => caja.remove(), menosMovimiento() ? 0 : 160);
      if (!respuesta) boton.focus({ preventScroll: true });
      resolver(respuesta);
    };
    const alTeclado = (ev) => { if (ev.key === "Escape") cerrar(false); };
    confirmacionAbierta = cerrar;

    caja.querySelector(".ca-si").addEventListener("click", (ev) => { ev.stopPropagation(); cerrar(true); });
    caja.querySelector(".ca-no").addEventListener("click", (ev) => { ev.stopPropagation(); cerrar(false); });
    caja.addEventListener("click", (ev) => ev.stopPropagation());
    document.addEventListener("keydown", alTeclado);
    caja.querySelector(".ca-no").focus({ preventScroll: true }); // lo seguro queda seleccionado
    // Que se vea la pregunta si quedó fuera de la pantalla.
    const r = caja.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 80 || r.top < altoCabecera()) caja.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
}

/** Hace aparecer un bloque con un fundido corto (en vez de saltar de golpe). */
function entrarSuave(el) {
  el.classList.remove("entrando");
  void el.offsetWidth; // reinicia la animación
  el.classList.add("entrando");
}

function cambiarTab(nombre) {
  const nueva = $("#tab-" + nombre);
  const cambia = nueva && nueva.hidden; // ¿de verdad se cambia de pestaña?
  $$(".tab").forEach((t) => { t.hidden = t.id !== "tab-" + nombre; });
  if (cambia) entrarSuave(nueva);
  $$(".nav-inferior button").forEach((b) => {
    const activo = b.dataset.tab === nombre;
    b.classList.toggle("activo", activo);
    if (activo) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  cerrarPickerMes();
  if (cambia) window.scrollTo({ top: 0, behavior: "instant" });
  if (nombre === "graficos") cargarGraficos();
  if (nombre === "movimientos") asegurarFormEscritorio();
}

async function cargarMiembros() {
  const lista = $("#lista-miembros");
  const { data, error } = await sb
    .from("miembros")
    .select("user_id, email, rol, nombre")
    .eq("hogar_id", estado.hogar.id)
    .order("creado_en");

  if (error) {
    lista.innerHTML = `<li class="muted">${escaparHTML(traducirError(error))}</li>`;
    return;
  }

  // user_id -> nombre (o el correo si esa persona aún no puso su nombre)
  estado.nombres = Object.fromEntries(data.map((m) => [m.user_id, m.nombre || m.email]));

  // Filtro "Ver lo registrado por" (solo tiene sentido con 2 o más personas).
  if (estado.persona && !estado.nombres[estado.persona]) estado.persona = "";
  const opciones = `<option value="">Todo el hogar</option>` + data.map((m) =>
    `<option value="${escaparHTML(m.user_id)}">${escaparHTML(m.nombre || m.email)}${m.user_id === estado.usuario.id ? " (yo)" : ""}</option>`).join("");
  $$("[data-filtro-persona]").forEach((s) => { s.innerHTML = opciones; s.value = estado.persona; });
  $$(".filtro-persona").forEach((l) => { l.hidden = data.length < 2; });

  // Personas en la cabecera: avatares + "Tú, Ana, Mateo"
  const primero = (m) => (m.user_id === estado.usuario.id ? "Tú" : (m.nombre || m.email).split(/[\s@]/)[0]);
  const orden = [...data].sort((a, b) => (a.user_id === estado.usuario.id ? -1 : b.user_id === estado.usuario.id ? 1 : 0));
  $("#cab-avatares").innerHTML = orden.slice(0, 4).map((m) =>
    `<span class="avatar" title="${escaparHTML(m.nombre || m.email)}">${escaparHTML(iniciales(m.nombre || m.email))}</span>`).join("");
  $("#cab-nombres").textContent = orden.slice(0, 3).map(primero).join(", ") + (orden.length > 3 ? ` y ${orden.length - 3} más` : "");

  lista.innerHTML = data.map((m) => {
    const soyYo = m.user_id === estado.usuario.id;
    const quitar = estado.rol === "admin" && !soyYo
      ? `<button type="button" class="btn-quitar" data-quitar="${escaparHTML(m.user_id)}">Quitar</button>`
      : "";
    return `<li>
      <div class="detalle">
        <strong>${escaparHTML(m.nombre || "(sin nombre)")}</strong>${soyYo ? " (tú)" : ""}<br>
        <span class="muted">${escaparHTML(m.email)} · ${escaparHTML(NOMBRES_ROL[m.rol] || m.rol)}</span>
      </div>${quitar}
    </li>`;
  }).join("");
}

// =====================================================================
// Datos del mes: movimientos y pagos pendientes
// =====================================================================
async function cargarDatosMes() {
  actualizarSelectorMes();
  const { desde, hasta } = rangoMes();

  // Crea los pagos de los gastos fijos de este mes (si todavía no existen).
  await sb.rpc("generar_pagos_mes", { p_hogar: estado.hogar.id, p_mes: desde });

  const [movs, pagos] = await Promise.all([
    sb.from("movimientos").select("*")
      .eq("hogar_id", estado.hogar.id)
      .gte("fecha", desde).lt("fecha", hasta)
      .order("fecha", { ascending: false })
      .order("creado_en", { ascending: false }),
    sb.from("pagos").select("*")
      .eq("hogar_id", estado.hogar.id)
      .gte("fecha_venc", desde).lt("fecha_venc", hasta)
      .order("fecha_venc"),
  ]);

  if (movs.error) {
    $("#lista-mov").innerHTML = `<li class="vacio">${escaparHTML(traducirError(movs.error))}</li>`;
    return;
  }
  estado.movimientos = movs.data;
  estado.pagosMes = pagos.error ? [] : pagos.data;
  estado.pendientes = estado.pagosMes.filter((p) => !p.pagado && p.tipo !== "ingreso");
  estado.porCobrar = estado.pagosMes.filter((p) => !p.pagado && p.tipo === "ingreso");
  renderResumen();
  renderMovimientos();
  renderPagosMes();
  renderCalendario();
  renderPresupuestos();
  renderFijos(); // los semanales muestran cuántas veces caen en el mes visto
  $$(".reporte-mes").forEach((el) => { el.textContent = nombreMesLargo(estado.mes); });
  if (!$("#tab-graficos").hidden) cargarGraficos();
}

// =====================================================================
// Presupuestos por categoría
// =====================================================================
async function cargarPresupuestos() {
  const { data, error } = await sb.from("presupuestos").select("*")
    .eq("hogar_id", estado.hogar.id)
    .order("categoria");
  if (error) {
    $("#lista-pres").innerHTML = `<li class="vacio">${escaparHTML(traducirError(error))}</li>`;
    return;
  }
  estado.presupuestos = data;
  renderPresupuestos();
}

/** Cuánto se gastó en el mes visto en la categoría del presupuesto (misma moneda). */
function calcularPresupuestos() {
  return estado.presupuestos.map((p) => {
    const clave = p.categoria.trim().toLowerCase();
    const gastado = estado.movimientos
      .filter((m) => m.tipo === "egreso" && m.moneda === p.moneda && m.categoria.trim().toLowerCase() === clave)
      .reduce((t, m) => t + Number(m.monto), 0);
    const pct = Math.round((gastado / Number(p.limite)) * 100);
    const nivel = pct >= 100 ? "rojo" : pct >= 80 ? "amarillo" : "verde";
    return { ...p, gastado, pct, nivel, queda: Number(p.limite) - gastado };
  });
}

function renderPresupuestos() {
  const datos = calcularPresupuestos();

  // Alertas en el Resumen (80% o más): se muestran las 2 más críticas y el resto se agrupa.
  const alertas = datos.filter((d) => d.pct >= 80).sort((a, b) => b.pct - a.pct);
  const caja = $("#alertas-pres");
  caja.classList.toggle("todas", estado.alertasAbiertas);
  // En el celular se ven las 2 más críticas (las demás llevan la clase "extra"); en computadora, todas.
  caja.innerHTML = alertas.map((d, i) => `<div class="alerta-fila ${d.nivel} ${i >= 2 ? "extra" : ""}" role="alert">
      <button type="button" class="alerta-cab" data-abrir-alerta aria-expanded="false">
        <span aria-hidden="true">${d.nivel === "rojo" ? "⛔" : "⚠️"}</span>
        <span class="texto"><strong>${escaparHTML(d.categoria)}:</strong> ${d.nivel === "rojo"
          ? `te pasaste del presupuesto (${d.pct}%, ${escaparHTML(dinero(-d.queda, d.moneda))} de más)`
          : `ya usaste el ${d.pct}% del presupuesto (quedan ${escaparHTML(dinero(d.queda, d.moneda))})`}</span>
        <span class="mini-barra" aria-hidden="true"><span style="width:${Math.min(100, d.pct)}%"></span></span>
        <svg class="icono chevron" aria-hidden="true"><use href="#i-abajo"/></svg>
      </button>
      <div class="alerta-detalle" hidden>
        Gastaste ${escaparHTML(dinero(d.gastado, d.moneda))} de un límite de ${escaparHTML(dinero(d.limite, d.moneda))} este mes.<br>
        <button type="button" data-ver-pres="${escaparHTML(d.categoria)}">Ver o cambiar el presupuesto</button>
      </div>
    </div>`).join("")
    + (alertas.length > 2
      ? `<button type="button" class="btn-mas-alertas" data-mas-alertas>${estado.alertasAbiertas ? "Mostrar menos" : `Ver todas las alertas (${alertas.length})`}</button>`
      : "");
  $(".punto-aviso").hidden = !alertas.length;
  $("#btn-avisos").setAttribute("aria-label", alertas.length
    ? `Avisos de presupuesto: ${alertas.length}` : "Avisos de presupuesto: ninguno");

  // Presupuestos compactos en la columna derecha del Resumen (barra de 10 segmentos).
  $("#res-presupuestos").innerHTML = datos.length
    ? [...datos].sort((a, b) => b.pct - a.pct).slice(0, 5).map((d) => {
      const llenos = Math.min(10, Math.round(d.pct / 10));
      return `<li class="${d.nivel}">
        <strong>${escaparHTML(d.categoria)}</strong>
        <span class="segmentos" aria-hidden="true">${Array.from({ length: 10 }, (_, i) => `<i class="${i < llenos ? "lleno" : ""}"></i>`).join("")}</span>
        <span class="pct">${d.pct}%</span>
        <span class="montos"><b>${escaparHTML(dinero(d.gastado, d.moneda))}</b> de ${escaparHTML(dinero(d.limite, d.moneda))}
          ${d.nivel === "rojo" ? `<span class="se-paso">· ¡Te pasaste!</span>` : ""}</span>
      </li>`;
    }).join("")
    : `<li class="muted">Aún no tienes presupuestos. Créalos en Metas.</li>`;

  const lista = $("#lista-pres");
  if (!datos.length) {
    lista.innerHTML = `<li class="vacio">Todavía no tienes presupuestos.</li>`;
    return;
  }
  lista.innerHTML = datos.map((d) => {
    const marca = `data-pres="${escaparHTML(d.categoria)}"`;
    const texto = d.nivel === "rojo"
      ? `⛔ Te pasaste por ${dinero(-d.queda, d.moneda)}`
      : d.nivel === "amarillo"
        ? `⚠️ Cuidado: quedan ${dinero(d.queda, d.moneda)}`
        : `✓ Quedan ${dinero(d.queda, d.moneda)}`;
    return `<li ${marca}>
      <div class="mov-fila">
        <div class="mov-titulo">${escaparHTML(d.categoria)}</div>
        <div class="mov-monto">${d.pct}%</div>
      </div>
      <div class="barra grande ${d.nivel}"><span style="width:${Math.min(100, d.pct)}%"></span></div>
      <div class="mov-meta">${escaparHTML(dinero(d.gastado, d.moneda))} gastados de ${escaparHTML(dinero(d.limite, d.moneda))}</div>
      <div class="estado-pres ${d.nivel}">${escaparHTML(texto)}</div>
      <div class="mov-acciones">
        <button type="button" class="solo-editor" data-editar-pres="${escaparHTML(d.categoria)}">Editar</button>
        <button type="button" class="solo-admin borrar" data-eliminar-pres="${escaparHTML(d.categoria)}">Eliminar</button>
      </div>
    </li>`;
  }).join("");
}

function abrirFormPres(pres = null) {
  const form = $("#form-pres");
  form.reset();
  mensaje($("#pres-mensaje"), "");
  estado.editandoPres = pres ? pres.categoria : null;
  $("#pres-titulo").textContent = pres ? "Editar presupuesto" : "Nuevo presupuesto";
  $("#pres-categoria").readOnly = !!pres;
  $("#pres-categoria").value = pres ? pres.categoria : "";
  $("#pres-moneda").value = pres ? pres.moneda : estado.moneda;
  $("#pres-limite").value = pres ? pres.limite : "";
  form.classList.remove("saliendo");
  form.hidden = false;
  irAlFormulario(form);
}

function cerrarFormPres() {
  ocultarSuave($("#form-pres"));
  estado.editandoPres = null;
}

async function guardarPres(ev) {
  ev.preventDefault();
  const msg = $("#pres-mensaje");
  const categoria = $("#pres-categoria").value.trim();
  const limite = leerMonto($("#pres-limite").value);
  const moneda = $("#pres-moneda").value === "USD" ? "USD" : "PEN";
  if (!categoria) return mensaje(msg, "Escribe la categoría (ej.: Comida).");
  if (limite === null) return mensaje(msg, "Escribe un límite mayor que 0 (máximo 2 decimales).");

  await conBotonOcupado(botonEnvio(ev), async () => {
    let error;
    if (estado.editandoPres) {
      ({ error } = await sb.from("presupuestos").update({ limite, moneda })
        .eq("hogar_id", estado.hogar.id).eq("categoria", estado.editandoPres));
    } else {
      const repetido = estado.presupuestos.some((p) => p.categoria.trim().toLowerCase() === categoria.toLowerCase());
      if (repetido) return mensaje(msg, "Ya hay un presupuesto para esa categoría. Tócale «Editar».");
      ({ error } = await sb.from("presupuestos")
        .insert({ hogar_id: estado.hogar.id, categoria, limite, moneda, creado_por: estado.usuario.id }));
    }
    if (error) return mensaje(msg, traducirError(error));
    cerrarFormPres();
    await cargarPresupuestos();
  });
}

// =====================================================================
// Metas de ahorro
// =====================================================================
async function cargarMetas() {
  const { data, error } = await sb.from("metas").select("*")
    .eq("hogar_id", estado.hogar.id)
    .order("creado_en");
  if (error) {
    $("#lista-metas").innerHTML = `<li class="vacio">${escaparHTML(traducirError(error))}</li>`;
    return;
  }
  estado.metas = data;
  renderMetas();
}

/** Meses completos que quedan hasta una fecha (mínimo 1). */
function mesesHasta(iso) {
  const [a, m] = iso.split("-").map(Number);
  const hoy = new Date();
  return Math.max(1, (a - hoy.getFullYear()) * 12 + (m - 1 - hoy.getMonth()));
}

function renderMetas() {
  // Metas compactas en el Resumen
  $("#res-metas").innerHTML = estado.metas.length
    ? estado.metas.slice(0, 4).map((m) => {
      const pct = Math.min(100, Math.round((Number(m.ahorrado) / Number(m.objetivo)) * 100));
      return `<li>
        <div class="fila-meta"><strong>${escaparHTML(m.nombre)}</strong>
          <span>${escaparHTML(dinero(m.ahorrado, m.moneda))} / ${escaparHTML(dinero(m.objetivo, m.moneda))} <b>${pct}%</b></span></div>
        <div class="barra"><span style="width:${pct}%"></span></div>
      </li>`;
    }).join("")
    : `<li class="muted">Aún no tienes metas. Créalas en Metas.</li>`;

  const lista = $("#lista-metas");
  if (!estado.metas.length) {
    lista.innerHTML = `<li class="vacio">Todavía no tienes metas de ahorro.</li>`;
    return;
  }
  lista.innerHTML = estado.metas.map((m) => {
    const objetivo = Number(m.objetivo);
    const ahorrado = Number(m.ahorrado);
    const pct = Math.min(100, Math.round((ahorrado / objetivo) * 100));
    const falta = Math.max(0, objetivo - ahorrado);
    let plan = "";
    if (falta > 0 && m.fecha_objetivo) {
      const vencida = diasHasta(m.fecha_objetivo) < 0;
      const [fa, fm, fd] = m.fecha_objetivo.split("-").map(Number);
      const fechaTxt = new Date(fa, fm - 1, fd).toLocaleDateString("es-PE", { day: "numeric", month: "long", year: "numeric" });
      plan = vencida
        ? `<div class="estado-pres rojo">La fecha objetivo (${escaparHTML(fechaTxt)}) ya pasó.</div>`
        : `<div class="mov-meta">Para llegar al ${escaparHTML(fechaTxt)}: ahorra
            <strong>${escaparHTML(dinero(falta / mesesHasta(m.fecha_objetivo), m.moneda))} al mes</strong>.</div>`;
    }
    return `<li>
      <div class="mov-fila">
        <div class="mov-titulo">${escaparHTML(m.nombre)}</div>
        <div class="mov-monto">${pct}%</div>
      </div>
      <div class="barra grande"><span style="width:${pct}%"></span></div>
      <div class="mov-meta"><strong>${escaparHTML(dinero(ahorrado, m.moneda))}</strong> de ${escaparHTML(dinero(objetivo, m.moneda))}</div>
      ${falta === 0
        ? `<p class="terminada">🎉 ¡Meta cumplida!</p>`
        : `<div class="mov-meta">Te falta ${escaparHTML(dinero(falta, m.moneda))}</div>${plan}`}
      <div class="fila-aporte solo-editor">
        <input type="number" inputmode="decimal" step="0.01" min="0.01" placeholder="Monto" data-monto-meta="${escaparHTML(m.id)}" aria-label="Monto a aportar o retirar">
        <button type="button" class="sumar" data-aportar="${escaparHTML(m.id)}">+ Aportar</button>
        <button type="button" class="restar" data-retirar="${escaparHTML(m.id)}">− Retirar</button>
      </div>
      <div class="mov-acciones">
        <button type="button" class="solo-editor" data-editar-meta="${escaparHTML(m.id)}">Editar</button>
        <button type="button" class="solo-admin borrar" data-eliminar-meta="${escaparHTML(m.id)}">Eliminar</button>
      </div>
    </li>`;
  }).join("");
}

function abrirFormMeta(meta = null) {
  const form = $("#form-meta");
  form.reset();
  mensaje($("#meta-mensaje"), "");
  estado.editandoMeta = meta ? meta.id : null;
  $("#meta-titulo").textContent = meta ? "Editar meta" : "Nueva meta";
  $("#meta-ahorrado-campo").hidden = !!meta; // al editar, lo ahorrado cambia con Aportar/Retirar
  $("#meta-moneda").value = meta ? meta.moneda : estado.moneda;
  if (meta) {
    $("#meta-nombre").value = meta.nombre;
    $("#meta-objetivo").value = meta.objetivo;
    $("#meta-fecha").value = meta.fecha_objetivo || "";
  }
  form.classList.remove("saliendo");
  form.hidden = false;
  irAlFormulario(form);
}

function cerrarFormMeta() {
  ocultarSuave($("#form-meta"));
  estado.editandoMeta = null;
}

async function guardarMeta(ev) {
  ev.preventDefault();
  const msg = $("#meta-mensaje");
  const nombre = $("#meta-nombre").value.trim();
  const objetivo = leerMonto($("#meta-objetivo").value);
  const ahorradoTexto = $("#meta-ahorrado").value.trim();
  const ahorrado = ahorradoTexto === "" || Number(ahorradoTexto) === 0 ? 0 : leerMonto(ahorradoTexto);
  const fecha = $("#meta-fecha").value;
  if (!nombre) return mensaje(msg, "Escribe un nombre (ej.: Viaje a Cusco).");
  if (objetivo === null) return mensaje(msg, "Escribe cuánto quieres juntar (mayor que 0).");
  if (ahorrado === null) return mensaje(msg, "Lo ahorrado debe ser un monto válido (máximo 2 decimales).");
  if (fecha && !fechaValida(fecha)) return mensaje(msg, "Elige una fecha válida.");

  const datos = {
    nombre, objetivo,
    moneda: $("#meta-moneda").value === "USD" ? "USD" : "PEN",
    fecha_objetivo: fecha || null,
  };
  await conBotonOcupado(botonEnvio(ev), async () => {
    const { error } = estado.editandoMeta
      ? await sb.from("metas").update(datos).eq("id", estado.editandoMeta)
      : await sb.from("metas").insert({ ...datos, ahorrado, hogar_id: estado.hogar.id, creado_por: estado.usuario.id });
    if (error) return mensaje(msg, traducirError(error));
    cerrarFormMeta();
    await cargarMetas();
  });
}

// =====================================================================
// Selector de mes
// =====================================================================
const mayuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const nombreMesLargo = (f) => mayuscula(f.toLocaleDateString("es-PE", { month: "long", year: "numeric" }));
const nombreMesCorto = (f) => mayuscula(f.toLocaleDateString("es-PE", { month: "short" }).replace(".", ""));
const esMesActual = (f) => primerDiaDelMes(new Date()).getTime() === f.getTime();

function actualizarSelectorMes() {
  const m = estado.mes;
  const anterior = new Date(m.getFullYear(), m.getMonth() - 1, 1);
  const siguiente = new Date(m.getFullYear(), m.getMonth() + 1, 1);
  $("#etiqueta-mes").textContent = nombreMesLargo(m);
  $$(".titulo-mes").forEach((el) => { el.textContent = nombreMesLargo(m); });
  // Nombre corto en el celular ("Nov") y completo en computadora ("Noviembre").
  const largo = (f) => mayuscula(f.toLocaleDateString("es-PE", { month: "long" }));
  $("#mes-anterior").innerHTML = `<span class="mes-corto">${nombreMesCorto(anterior)}</span><span class="mes-largo">${largo(anterior)}</span>`;
  $("#mes-siguiente").innerHTML = `<span class="mes-corto">${nombreMesCorto(siguiente)}</span><span class="mes-largo">${largo(siguiente)}</span>`;
  $$(".btn-mes")[0].setAttribute("aria-label", "Ir a " + nombreMesLargo(anterior));
  $$(".btn-mes")[1].setAttribute("aria-label", "Ir a " + nombreMesLargo(siguiente));

  const aviso = $("#aviso-mes");
  if (esMesActual(m)) {
    aviso.innerHTML = `<span class="chip-hoy">● Este es el mes actual</span>`;
  } else {
    const hoy = nombreMesLargo(primerDiaDelMes(new Date()));
    aviso.innerHTML = `<button type="button" data-volver-hoy>↩ Volver a ${escaparHTML(hoy)} (hoy)</button>`;
  }
}

/** Cambia el mes que se está viendo y recarga todo. */
function irAMes(fecha) {
  estado.mes = primerDiaDelMes(fecha);
  estado.diaElegido = null;
  cerrarFormMov();
  cerrarPickerMes();
  // Mientras llegan los datos del otro mes, el contenido se atenúa un poco (sin parpadear).
  const contenido = $(".contenido");
  contenido.classList.add("actualizando");
  cargarDatosMes().finally(() => contenido.classList.remove("actualizando"));
}

let pickerAnio = new Date().getFullYear();

function abrirPickerMes() {
  pickerAnio = estado.mes.getFullYear();
  renderPickerMes();
  $("#picker-mes").hidden = false;
}
function cerrarPickerMes() { $("#picker-mes").hidden = true; }

function renderPickerMes() {
  $("#picker-anio").textContent = pickerAnio;
  const hoy = primerDiaDelMes(new Date());
  $("#picker-meses").innerHTML = Array.from({ length: 12 }, (_, i) => {
    const f = new Date(pickerAnio, i, 1);
    const clases = [
      f.getTime() === estado.mes.getTime() ? "elegido" : "",
      f.getTime() === hoy.getTime() ? "hoy" : "",
    ].join(" ");
    return `<button type="button" class="${clases}" data-elegir-mes="${i}">${nombreMesCorto(f)}</button>`;
  }).join("");
}

// =====================================================================
// Calendario
// =====================================================================
const montoCorto = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(".0", "") + "k" : String(Math.round(n)));

function renderCalendario() {
  const m = estado.mes;
  const diasMes = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const huecos = (m.getDay() + 6) % 7; // lunes = 0
  const hoyISO = aISO(new Date());
  if (!estado.diaElegido) estado.diaElegido = esMesActual(m) ? hoyISO : null;

  // Agrupar por día (solo moneda elegida para los montos).
  const porDia = {};
  const dia = (iso) => (porDia[iso] ??= { ing: 0, gas: 0, pagos: [] });
  for (const mv of estado.movimientos) {
    if (mv.moneda !== estado.moneda) continue;
    dia(mv.fecha)[mv.tipo === "ingreso" ? "ing" : "gas"] += Number(mv.monto);
  }
  for (const p of estado.pagosMes) dia(p.fecha_venc).pagos.push(p);

  let html = "";
  for (let i = 0; i < huecos; i++) html += `<span class="cal-dia vacio"></span>`;
  for (let d = 1; d <= diasMes; d++) {
    const iso = aISO(new Date(m.getFullYear(), m.getMonth(), d));
    const info = porDia[iso] || { ing: 0, gas: 0, pagos: [] };
    const puntos = info.pagos.map((p) => `<i class="${estadoPago(p).color || "gris"}"></i>`).join("");
    const clases = ["cal-dia", iso === hoyISO ? "hoy" : "", iso === estado.diaElegido ? "elegido" : ""].join(" ");
    // En computadora: etiquetas con el nombre y monto de cada pago (máx. 2) y los totales del día.
    const etiquetas = info.pagos.slice(0, 2).map((p) =>
      `<span class="evento ${estadoPago(p).color || "gris"} ${p.tipo === "ingreso" ? "cobro" : ""}">${p.tipo === "ingreso" ? "+" : ""}${escaparHTML(dinero(p.monto, p.moneda))}<small>${escaparHTML(p.descripcion.replace(/\s*\(cuota.*\)$/, ""))}</small></span>`).join("")
      + (info.pagos.length > 2 ? `<span class="evento-mas">+${info.pagos.length - 2} más</span>` : "");
    html += `<button type="button" class="${clases}" data-dia="${iso}" aria-label="${escaparHTML(fechaLarga(iso))}">
      <span class="num">${d}</span>
      ${puntos ? `<span class="puntos">${puntos}</span>` : ""}
      ${etiquetas ? `<span class="eventos">${etiquetas}</span>` : ""}
      ${info.ing ? `<span class="mini positivo">+${montoCorto(info.ing)}</span>` : ""}
      ${info.gas ? `<span class="mini negativo">−${montoCorto(info.gas)}</span>` : ""}
    </button>`;
  }
  $("#cal-dias").innerHTML = html;
  renderDetalleDia();
}

function fechaLarga(iso) {
  const [a, m, d] = iso.split("-").map(Number);
  return mayuscula(new Date(a, m - 1, d).toLocaleDateString("es-PE", { weekday: "long", day: "numeric", month: "long" }));
}

function renderDetalleDia() {
  const iso = estado.diaElegido;
  if (!iso) {
    $("#cal-detalle-titulo").textContent = "Toca un día para ver sus pagos y movimientos.";
    $("#cal-detalle-pagos").innerHTML = "";
    $("#cal-detalle-movs").innerHTML = "";
    $("#cal-sub-pagos").hidden = $("#cal-sub-movs").hidden = true;
    return;
  }
  const pagos = estado.pagosMes.filter((p) => p.fecha_venc === iso);
  const movs = estado.movimientos.filter((mv) => mv.fecha === iso);
  $("#cal-detalle-titulo").textContent = fechaLarga(iso);
  // Filas compactas (una línea cada una), igual que en "Pagos del mes".
  $("#cal-sub-pagos").hidden = !pagos.length;
  $("#cal-sub-movs").hidden = !movs.length;
  $("#cal-detalle-pagos").innerHTML = pagos.map(itemPagoCompactoHTML).join("");
  $("#cal-detalle-movs").innerHTML = movs.length
    ? movs.map(itemMovCompactoHTML).join("")
    : (pagos.length ? "" : `<li class="vacio">Nada registrado este día.</li>`);
}

/** Fila compacta de un movimiento: ícono, nombre, detalle, quién, monto y botones pequeños. */
function itemMovCompactoHTML(m) {
  const esIngreso = m.tipo === "ingreso";
  const titulo = esIngreso ? (m.fuente || "Ingreso") : m.categoria;
  const ico = esIngreso ? "💰" : (ICONOS_CATEGORIA[m.categoria.trim().toLowerCase()] || "🧾");
  const quien = m.creado_por === estado.usuario.id ? "ti" : (estado.nombres[m.creado_por] || "otra persona").split(" ")[0];
  const tipo = esIngreso ? "Ingreso" : m.clase === "fijo" ? "Fijo" : "Variable";
  const detalle = [m.nota, `por ${quien}`].filter(Boolean).join(" · ");
  return `<li>
    <span class="c-ico" aria-hidden="true">${ico}</span>
    <span class="c-info">
      <strong>${escaparHTML(titulo)} <span class="etiqueta">${tipo}</span></strong>
      <small>${escaparHTML(detalle)}</small>
    </span>
    <span class="c-monto ${esIngreso ? "positivo" : "negativo"}">${esIngreso ? "+" : "−"}${escaparHTML(dinero(m.monto, m.moneda))}</span>
    <span class="c-acciones">
      <button type="button" class="solo-editor" data-editar="${escaparHTML(m.id)}" aria-label="Editar ${escaparHTML(titulo)}" title="Editar">✏️</button>
      <button type="button" class="solo-admin" data-borrar="${escaparHTML(m.id)}" aria-label="Borrar ${escaparHTML(titulo)}" title="Borrar">🗑️</button>
    </span>
  </li>`;
}

// =====================================================================
// Gráficos (Chart.js)
// =====================================================================
const COLORES = { serie1: "#257de0", serie2: "#f47230", serie3: "#00b894", texto: "#666666", rejilla: "#e7e7e7", base: "#c2c2c2" };
const graficos = {};

async function cargarGraficos() {
  if (!window.Chart) return;
  Chart.defaults.font.family = "system-ui, -apple-system, 'Segoe UI', sans-serif";
  Chart.defaults.animation.duration = 450; // corta y suave (la de fábrica dura 1 segundo)
  Chart.defaults.animation.easing = "easeOutCubic";
  const d = await datosGraficos();
  if (!d) return;
  const { meses, valores, orden } = d;

  for (const g of definicionesGraficos(d)) {
    graficos[g.id]?.destroy();
    graficos[g.id] = new Chart($("#graf-" + g.id), configGrafico(g));
  }

  // Leyenda de la dona (nombre, color y %) y total
  const total = orden.reduce((t, [, v]) => t + v, 0);
  $("#graf-total").textContent = dinero(total);
  $("#leyenda-cat").innerHTML = orden.length
    ? orden.map(([k, v], i) => `<li><i style="background:${colorCategoria(k, i)}"></i>
        <span>${escaparHTML(k)}</span><b>${total ? Math.round((v / total) * 100) : 0}%</b></li>`).join("")
    : `<li class="muted">Sin gastos este mes.</li>`;

  // Datos destacados
  const [catTop, catMonto] = orden[0] || ["—", 0];
  $("#dest-cat").textContent = catTop;
  $("#dest-cat-monto").textContent = orden.length ? dinero(catMonto) : "";
  if (d.diaMayor) {
    const [a, m, dd] = d.diaMayor.fecha.split("-").map(Number);
    $("#dest-dia").textContent = mayuscula(new Date(a, m - 1, dd).toLocaleDateString("es-PE", { weekday: "long", day: "numeric" }));
    $("#dest-dia-monto").textContent = dinero(d.diaMayor.total);
  } else {
    $("#dest-dia").textContent = "—";
    $("#dest-dia-monto").textContent = "";
  }
  const actual = valores[5].gas, previo = valores[4].gas;
  if (previo > 0) {
    const cambio = Math.round(((actual - previo) / previo) * 100);
    $("#dest-cambio").textContent = (cambio > 0 ? "▲ +" : cambio < 0 ? "▼ " : "") + cambio + "%";
    $("#dest-cambio").className = cambio > 0 ? "negativo" : "positivo";
    $("#dest-cambio-txt").textContent = `${dinero(actual)} vs. ${dinero(previo)} en ${nombreMesLargo(meses[4]).split(" ")[0].toLowerCase()}`;
  } else {
    $("#dest-cambio").textContent = "—";
    $("#dest-cambio").className = "";
    $("#dest-cambio-txt").textContent = "No hay gastos el mes anterior para comparar.";
  }
  tablaDatos("#tabla-evolucion", ["Mes", "Ingresos", "Gastos", "Saldo"],
    meses.map((f, i) => [nombreMesLargo(f), valores[i].ing, valores[i].gas, valores[i].ing - valores[i].gas]));
  tablaDatos("#tabla-tipos", ["Mes", "Fijos", "Variables"],
    meses.map((f, i) => [nombreMesLargo(f), valores[i].fijo, valores[i].variable]));
  $("#graf-cat-mes").textContent = nombreMesLargo(estado.mes);
  tablaDatos("#tabla-categorias", ["Categoría", "Gasto"], orden);
}

/** Los 3 gráficos (mismo diseño en pantalla, PDF y Excel). */
// Colores por categoría: orden fijo de la paleta validada; "Otros" siempre gris.
const PALETA = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const colorCategoria = (nombre, i) => (nombre === "Otros" ? "#9aa5b1" : PALETA[i % PALETA.length]);

function definicionesGraficos({ etiquetas, valores, orden }) {
  return [
    {
      id: "categorias", tipo: "dona", titulo: "Gastos por categoría — " + nombreMesLargo(estado.mes),
      etiquetas: orden.map(([k]) => k), valores: orden.map(([, v]) => v),
      colores: orden.map(([k], i) => colorCategoria(k, i)),
    },
    {
      id: "evolucion", tipo: "linea", titulo: "Evolución de ingresos y gastos", etiquetas, opciones: {},
      series: [
        { label: "Ingresos", data: valores.map((v) => v.ing), color: COLORES.serie1 },
        { label: "Gastos", data: valores.map((v) => v.gas), color: COLORES.serie2 },
      ],
    },
    {
      id: "tipos", titulo: "Tipos de gasto por mes", etiquetas, opciones: { apilado: true },
      series: [
        { label: "Fijos", data: valores.map((v) => v.fijo), backgroundColor: COLORES.serie1 },
        { label: "Variables", data: valores.map((v) => v.variable), backgroundColor: COLORES.serie2 },
      ],
    },
  ];
}

/** Configuración de Chart.js según el tipo (barras, línea o dona). */
function configGrafico(g) {
  if (g.tipo === "dona") return configDona(g);
  if (g.tipo === "linea") return configLinea(g);
  return configBarras(g.etiquetas, g.series, g.opciones);
}

function configDona(g) {
  const total = g.valores.reduce((t, v) => t + v, 0);
  return {
    type: "doughnut",
    data: {
      labels: g.etiquetas,
      datasets: [{ data: g.valores, backgroundColor: g.colores, borderColor: "#ffffff", borderWidth: 2, hoverOffset: 6 }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "62%",
      plugins: {
        legend: { display: false }, // se usa la leyenda HTML (con %)
        tooltip: {
          callbacks: {
            label: (ctx) => `${ctx.label}: ${dinero(ctx.parsed)} (${total ? Math.round((ctx.parsed / total) * 100) : 0}%)`,
          },
        },
      },
    },
  };
}

function configLinea(g) {
  const cfg = configBarras(g.etiquetas, [], {});
  cfg.type = "line";
  cfg.data.datasets = g.series.map((s) => ({
    label: s.label,
    data: s.data,
    borderColor: s.color,
    backgroundColor: s.color + "22", // relleno suave
    fill: true,
    tension: 0.35,
    borderWidth: 2,
    pointRadius: 4,
    pointHoverRadius: 6,
    pointBackgroundColor: s.color,
    pointBorderColor: "#ffffff",
    pointBorderWidth: 2,
  }));
  cfg.options.scales.y.beginAtZero = true;
  return cfg;
}

/** Junta los datos de 6 meses (hasta el mes visto) en la moneda elegida. */
async function datosGraficos() {
  const fin = estado.mes;
  const inicio = new Date(fin.getFullYear(), fin.getMonth() - 5, 1);
  const hasta = new Date(fin.getFullYear(), fin.getMonth() + 1, 1);

  const { data, error } = await sb.from("movimientos")
    .select("tipo, clase, categoria, monto, moneda, fecha")
    .eq("hogar_id", estado.hogar.id)
    .eq("moneda", estado.moneda)
    .gte("fecha", aISO(inicio)).lt("fecha", aISO(hasta));
  if (error) return null;

  // Seis meses, aunque alguno no tenga datos.
  const meses = Array.from({ length: 6 }, (_, i) => new Date(inicio.getFullYear(), inicio.getMonth() + i, 1));
  const clave = (f) => aISO(f).slice(0, 7);
  const filas = Object.fromEntries(meses.map((f) => [clave(f), { ing: 0, gas: 0, fijo: 0, variable: 0 }]));
  for (const mv of data) {
    const r = filas[mv.fecha.slice(0, 7)];
    if (!r) continue;
    const n = Number(mv.monto);
    if (mv.tipo === "ingreso") { r.ing += n; continue; }
    r.gas += n;
    if (mv.clase === "fijo") r.fijo += n;
    else r.variable += n;
  }
  const etiquetas = meses.map((f) => nombreMesCorto(f) + (f.getMonth() === 0 || f === meses[0] ? " " + String(f.getFullYear()).slice(2) : ""));
  const valores = meses.map((f) => filas[clave(f)]);

  // Categorías del mes que se está viendo (top 8 + "Otros").
  const cats = {};
  for (const mv of data) {
    if (mv.tipo !== "egreso" || mv.fecha.slice(0, 7) !== clave(fin)) continue;
    const k = mv.categoria.trim();
    cats[k] = (cats[k] || 0) + Number(mv.monto);
  }
  let orden = Object.entries(cats).sort((a, b) => b[1] - a[1]);
  if (orden.length > 8) {
    const otros = orden.slice(7).reduce((t, [, v]) => t + v, 0);
    orden = [...orden.slice(0, 7), ["Otros", otros]];
  }

  // Día con más gasto en el mes visto
  const porDia = {};
  for (const mv of data) {
    if (mv.tipo !== "egreso" || mv.fecha.slice(0, 7) !== clave(fin)) continue;
    porDia[mv.fecha] = (porDia[mv.fecha] || 0) + Number(mv.monto);
  }
  const [fechaTop, totalTop] = Object.entries(porDia).sort((a, b) => b[1] - a[1])[0] || [];
  const diaMayor = fechaTop ? { fecha: fechaTop, total: totalTop } : null;

  return { meses, etiquetas, valores, orden, diaMayor };
}

/** Dibuja un gráfico fuera de pantalla y lo devuelve como imagen (para PDF/Excel). */
function graficoComoImagen(g, ancho = 1000, alto = 500) {
  const lienzo = document.createElement("canvas");
  lienzo.width = ancho;
  lienzo.height = alto;
  const cfg = configGrafico(g);
  cfg.options.responsive = false;
  cfg.options.animation = false;
  cfg.options.devicePixelRatio = 1;
  cfg.options.plugins.title = { display: true, text: g.titulo, color: "#191919", font: { size: 22, weight: "bold" }, align: "start" };
  if (g.tipo === "dona") {
    // En el PDF/Excel no está la leyenda HTML: se muestra a la derecha con el %.
    const total = g.valores.reduce((t, v) => t + v, 0);
    cfg.options.plugins.legend = {
      display: true, position: "right",
      labels: {
        font: { size: 16 }, color: "#333",
        generateLabels: (c) => c.data.labels.map((l, i) => ({
          text: `${l}  ${total ? Math.round((g.valores[i] / total) * 100) : 0}%`,
          fillStyle: g.colores[i], strokeStyle: g.colores[i], index: i,
        })),
      },
    };
  } else {
    cfg.options.plugins.legend.labels.font = { size: 16 };
    cfg.options.scales.x.ticks.font = { size: 15 };
    cfg.options.scales.y.ticks.font = { size: 15 };
  }
  cfg.plugins = [{ id: "fondo", beforeDraw: (c) => {
    const ctx = c.ctx; ctx.save(); ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height); ctx.restore();
  } }];
  const grafico = new Chart(lienzo, cfg);
  const url = lienzo.toDataURL("image/jpeg", 0.92); // JPEG: el PDF pesa mucho menos
  grafico.destroy();
  return url;
}

function configBarras(etiquetas, series, opciones = {}) {
  const eje = (apilado) => ({
    stacked: !!apilado,
    grid: { color: COLORES.rejilla },
    border: { color: COLORES.base },
    ticks: { color: COLORES.texto, callback: (v) => (typeof v === "number" ? montoCorto(v) : v) },
  });
  const ejeCat = { stacked: !!opciones.apilado, grid: { display: false }, border: { color: COLORES.base }, ticks: { color: COLORES.texto } };

  return {
    type: "bar",
    data: {
      labels: etiquetas,
      datasets: series.map((s) => ({
        ...s,
        borderRadius: 4,
        borderSkipped: "start",
        borderColor: "#ffffff",
        borderWidth: opciones.apilado ? { top: 2 } : 0,
        maxBarThickness: 28,
      })),
    },
    options: {
      indexAxis: opciones.horizontal ? "y" : "x",
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: opciones.horizontal ? "nearest" : "index", intersect: false },
      plugins: {
        legend: {
          display: !opciones.sinLeyenda,
          position: "top",
          align: "start",
          labels: { color: COLORES.texto, boxWidth: 12, boxHeight: 12, useBorderRadius: true, borderRadius: 3 },
        },
        tooltip: {
          callbacks: {
            label: (ctx) => `${ctx.dataset.label}: ${dinero(ctx.parsed[opciones.horizontal ? "x" : "y"])}`,
            footer: (items) => (opciones.apilado && items.length > 1
              ? "Total: " + dinero(items.reduce((t, it) => t + it.parsed.y, 0)) : ""),
          },
        },
      },
      scales: opciones.horizontal
        ? { x: eje(false), y: ejeCat }
        : { x: ejeCat, y: eje(opciones.apilado) },
    },
  };
}

function tablaDatos(selector, cabeceras, filas) {
  $(selector).innerHTML = filas.length
    ? `<table class="tabla-datos">
        <thead><tr>${cabeceras.map((c) => `<th>${escaparHTML(c)}</th>`).join("")}</tr></thead>
        <tbody>${filas.map((f) => `<tr>${f.map((v, i) => `<td>${escaparHTML(i === 0 ? v : dinero(v))}</td>`).join("")}</tr>`).join("")}</tbody>
      </table>`
    : `<p class="muted">Sin datos.</p>`;
}

// =====================================================================
// Gastos fijos (se repiten cada mes) y sus pagos
// =====================================================================
async function cargarFijos() {
  const { data, error } = await sb.from("fijos").select("*")
    .eq("hogar_id", estado.hogar.id)
    .order("dia_pago");
  if (error) {
    $("#lista-fijos").innerHTML = `<li class="vacio">${escaparHTML(traducirError(error))}</li>`;
    return;
  }
  estado.fijos = data;
  renderFijos();
}

/** Días entre hoy y una fecha AAAA-MM-DD (negativo = ya pasó). */
function diasHasta(texto) {
  const [a, m, d] = texto.split("-").map(Number);
  const hoy = new Date();
  const h = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  return Math.round((new Date(a, m - 1, d) - h) / 86400000);
}

function estadoPago(p) {
  const dias = diasHasta(p.fecha_venc);
  if (p.tipo === "ingreso") {
    if (p.pagado) return { color: "verde", texto: "✓ Cobrado" };
    if (dias < 0) return { color: "amarillo", texto: `Debió llegar hace ${-dias} ${dias === -1 ? "día" : "días"}` };
    if (dias === 0) return { color: "amarillo", texto: "Llega hoy" };
    return { color: "", texto: dias === 1 ? "Llega mañana" : `Llega en ${dias} días` };
  }
  if (p.pagado) return { color: "verde", texto: "✓ Pagado" };
  if (dias < 0) return { color: "rojo", texto: `Venció hace ${-dias} ${dias === -1 ? "día" : "días"}` };
  if (dias === 0) return { color: "amarillo", texto: "Vence hoy" };
  if (dias === 1) return { color: "amarillo", texto: "Vence mañana" };
  if (dias <= 3) return { color: "amarillo", texto: `Vence en ${dias} días` };
  return { color: "", texto: `Vence en ${dias} días` };
}

function renderPagosMes() {
  const lista = $("#lista-pagos-mes");
  if (!estado.pagosMes.length) {
    lista.innerHTML = `<p class="vacio">No hay pagos ni cobros fijos este mes. Agrégalos abajo en «Gastos e ingresos fijos».</p>`;
    return;
  }
  // Grupos desplegables: por pagar (abierto), por cobrar (abierto) y listos (cerrado), en filas compactas.
  const pendientes = estado.pagosMes.filter((p) => !p.pagado && p.tipo !== "ingreso");
  const porCobrar = estado.pagosMes.filter((p) => !p.pagado && p.tipo === "ingreso");
  const pagados = estado.pagosMes.filter((p) => p.pagado);
  const hayIngresos = estado.pagosMes.some((p) => p.tipo === "ingreso");
  const total = (l) => {
    const porMoneda = {};
    l.forEach((p) => { porMoneda[p.moneda] = (porMoneda[p.moneda] || 0) + Number(p.monto); });
    return Object.entries(porMoneda).map(([m, v]) => dinero(v, m)).join(" + ");
  };
  const vencidos = pendientes.filter((p) => estadoPago(p).color === "rojo").length;
  const grupo = (clave, titulo, items, abierto, extra = "") => `
    <details class="grupo-pagos" data-grupo="${clave}" ${abierto ? "open" : ""}>
      <summary>
        <svg class="icono flecha" aria-hidden="true"><use href="#i-der"/></svg>
        <span class="g-titulo">${titulo} <span class="g-cuenta">${items.length}</span>${extra}</span>
        <span class="g-total">${escaparHTML(total(items) || dinero(0))}</span>
      </summary>
      <ul class="lista-pagos compacta">${items.length
        ? items.map(itemPagoCompactoHTML).join("")
        : `<li class="vacio">${clave === "pendientes" ? "¡Todo pagado este mes! 🎉" : clave === "cobrar" ? "Ya cobraste todo lo de este mes. 🎉" : "Todavía no hay nada pagado ni cobrado este mes."}</li>`}</ul>
    </details>`;

  lista.innerHTML =
    grupo("pendientes", "Por pagar", pendientes, estado.grupoAbierto.pendientes,
      vencidos ? ` <span class="g-alerta">${vencidos} ${vencidos === 1 ? "vencido" : "vencidos"}</span>` : "")
    + (hayIngresos ? grupo("cobrar", "Por cobrar", porCobrar, estado.grupoAbierto.cobrar ?? true) : "")
    + grupo("pagados", hayIngresos ? "Pagados y cobrados" : "Pagados", pagados, estado.grupoAbierto.pagados);
}

/** Fila compacta de un pago: estado, nombre, fecha, monto y un botón pequeño. */
function itemPagoCompactoHTML(p) {
  const e = estadoPago(p);
  const nombre = p.descripcion.replace(/\s*\(cuota (\d+) de (\d+)\)$/, "");
  const cuota = (p.descripcion.match(/\(cuota (\d+) de (\d+)\)$/) || []).slice(1);
  const ingreso = p.tipo === "ingreso";
  const boton = p.pagado
    ? `<button type="button" class="solo-editor btn-mini" data-desmarcar="${escaparHTML(p.id)}" title="${ingreso ? "Quitar el cobro" : "Quitar el pago"}">Desmarcar</button>`
    : `<button type="button" class="solo-editor btn-mini pagar ${ingreso ? "cobrar" : ""}" data-pagar="${escaparHTML(p.id)}">${ingreso ? "Cobrado" : "Pagar"}</button>`;
  return `<li class="${e.color || "gris"} ${ingreso ? "es-ingreso" : ""}">
    <span class="p-punto" aria-hidden="true"></span>
    <span class="p-info">
      <strong>${escaparHTML(nombre)}</strong>
      <small>${escaparHTML(fechaCorta(p.fecha_venc))}${cuota.length ? ` · cuota ${cuota[0]}/${cuota[1]}` : ""} · <span class="p-estado">${escaparHTML(e.texto)}</span></small>
    </span>
    <span class="p-monto ${ingreso ? "positivo" : ""}">${ingreso ? "+" : ""}${escaparHTML(dinero(p.monto, p.moneda))}</span>
    ${boton}
  </li>`;
}

/** HTML de un pago (se usa en la lista del mes y en el detalle del calendario). */
function itemPagoHTML(p) {
  {
    const e = estadoPago(p);
    const boton = p.pagado
      ? `<button type="button" class="solo-editor" data-desmarcar="${escaparHTML(p.id)}">Desmarcar</button>`
      : `<button type="button" class="solo-editor pagar" data-pagar="${escaparHTML(p.id)}">Pagar</button>`;
    return `<li class="${e.color}">
      <div class="mov-fila">
        <div>
          <div class="mov-titulo">${escaparHTML(p.descripcion)}</div>
          <div class="mov-meta">${escaparHTML(fechaCorta(p.fecha_venc))}</div>
          <div class="estado-pago">${escaparHTML(e.texto)}</div>
        </div>
        <div class="mov-monto">${escaparHTML(dinero(p.monto, p.moneda))}</div>
      </div>
      <div class="mov-acciones">${boton}</div>
    </li>`;
  }
}

function renderFijos() {
  const lista = $("#lista-fijos");
  if (!estado.fijos.length) {
    lista.innerHTML = `<li class="vacio">Todavía no tienes gastos ni ingresos fijos.</li>`;
    return;
  }
  lista.innerHTML = estado.fijos.map((f) => {
    const semanal = f.frecuencia === "semanal";
    const cuando = semanal ? `Cada ${DIAS_SEMANA[f.dia_semana - 1].toLowerCase()}` : `Día ${f.dia_pago} de cada mes`;
    const veces = semanal ? vecesEnMes(f.dia_semana, estado.mes) : 1;
    const ingreso = f.tipo === "ingreso";
    return `<li class="${ingreso ? "fijo-ingreso" : ""}">
      <div class="mov-fila">
        <div>
          <div class="mov-titulo">${escaparHTML(f.descripcion)}</div>
          <div class="mov-meta">${ingreso ? `<span class="etiqueta ingreso">Ingreso</span>` : `<span class="etiqueta">${escaparHTML(f.categoria)}</span>`}
            <span class="etiqueta ${semanal ? "semanal" : ""}">${semanal ? "Semanal" : "Mensual"}</span> ${escaparHTML(cuando)}</div>
          ${semanal ? `<div class="mov-meta">${veces} veces en ${escaparHTML(nombreMesLargo(estado.mes).split(" ")[0].toLowerCase())} ≈ <strong>${escaparHTML(dinero(Number(f.monto) * veces, f.moneda))}</strong> al mes</div>` : ""}
        </div>
        <div class="mov-monto ${ingreso ? "positivo" : "negativo"}">${ingreso ? "+" : ""}${escaparHTML(dinero(f.monto, f.moneda))}${semanal ? "<small class='por'>/semana</small>" : ""}</div>
      </div>
      <div class="mov-acciones">
        <button type="button" class="solo-editor" data-editar-fijo="${escaparHTML(f.id)}">Editar</button>
        <button type="button" class="solo-admin borrar" data-eliminar-fijo="${escaparHTML(f.id)}">Eliminar</button>
      </div>
    </li>`;
  }).join("");
}

const DIAS_SEMANA = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];

/** Cuántas veces cae un día de la semana (1 = lunes … 7 = domingo) en el mes. */
function vecesEnMes(diaSemana, mes) {
  const dias = new Date(mes.getFullYear(), mes.getMonth() + 1, 0).getDate();
  let n = 0;
  for (let d = 1; d <= dias; d++) {
    const iso = ((new Date(mes.getFullYear(), mes.getMonth(), d).getDay() + 6) % 7) + 1;
    if (iso === diaSemana) n++;
  }
  return n;
}

/** Gasto fijo o ingreso fijo: cambia textos y oculta la categoría (los ingresos no la usan). */
function elegirTipoFijo(tipo) {
  const ingreso = tipo === "ingreso";
  $$("#fijo-tipo button").forEach((b) => {
    b.classList.toggle("activo", b.dataset.tipoFijo === tipo);
    b.setAttribute("aria-pressed", String(b.dataset.tipoFijo === tipo));
  });
  $("#form-fijo").dataset.tipo = tipo;
  $("#campo-fijo-categoria").hidden = ingreso;
  $("#fijo-descripcion").placeholder = ingreso ? "Ej.: Sueldo, Pensión, Alquiler cobrado" : "Ej.: Alquiler del depa";
  $("#fijo-pregunta-frecuencia").textContent = ingreso ? "¿Cada cuánto lo recibes?" : "¿Cada cuánto se paga?";
  $("#fijo-etiqueta-dia").textContent = ingreso ? "Día en que llega cada mes" : "Día de pago de cada mes";
}

/** Muestra "Día del mes" o "Día de la semana" según la frecuencia elegida. */
function elegirFrecuencia(frecuencia) {
  const semanal = frecuencia === "semanal";
  $$("#fijo-frecuencia button").forEach((b) => {
    b.classList.toggle("activo", b.dataset.frecuencia === frecuencia);
    b.setAttribute("aria-pressed", String(b.dataset.frecuencia === frecuencia));
  });
  $("#campo-dia-mes").hidden = semanal;
  $("#campo-dia-semana").hidden = !semanal;
  $("#fijo-ayuda-semanal").hidden = !semanal;
  $("#form-fijo").dataset.frecuencia = frecuencia;
}

function abrirFormFijo(fijo = null) {
  const form = $("#form-fijo");
  form.reset();
  mensaje($("#fijo-mensaje"), "");
  estado.editandoFijo = fijo ? fijo.id : null;
  $("#fijo-titulo").textContent = fijo ? (fijo.tipo === "ingreso" ? "Editar ingreso fijo" : "Editar gasto fijo") : "Nuevo fijo";
  $("#fijo-moneda").value = fijo ? fijo.moneda : estado.moneda;
  if (fijo) {
    $("#fijo-descripcion").value = fijo.descripcion;
    $("#fijo-categoria").value = fijo.categoria;
    $("#fijo-monto").value = fijo.monto;
    $("#fijo-dia").value = fijo.frecuencia === "semanal" ? "" : fijo.dia_pago;
    $("#fijo-dia-semana").value = fijo.dia_semana || 1;
  }
  elegirFrecuencia(fijo?.frecuencia === "semanal" ? "semanal" : "mensual");
  elegirTipoFijo(fijo?.tipo === "ingreso" ? "ingreso" : "gasto");
  form.classList.remove("saliendo");
  form.hidden = false;
  irAlFormulario(form);
  $("#fijo-descripcion").focus({ preventScroll: true });
}

function cerrarFormFijo() {
  ocultarSuave($("#form-fijo"));
  estado.editandoFijo = null;
}

async function guardarFijo(ev) {
  ev.preventDefault();
  const msg = $("#fijo-mensaje");
  const descripcion = $("#fijo-descripcion").value.trim();
  const categoria = $("#fijo-categoria").value.trim();
  const montoTexto = $("#fijo-monto").value.trim().replace(",", ".");
  const monto = Number(montoTexto);
  const semanal = $("#form-fijo").dataset.frecuencia === "semanal";
  const dia = Number($("#fijo-dia").value);
  const diaSemana = Number($("#fijo-dia-semana").value);

  if (!descripcion) return mensaje(msg, "Escribe un nombre (ej.: Alquiler del depa).");
  const esIngresoFijo = $("#form-fijo").dataset.tipo === "ingreso";
  if (!esIngresoFijo && !categoria) return mensaje(msg, "Escribe la categoría (ej.: Alquiler).");
  if (!Number.isFinite(monto) || monto <= 0 || !/^\d+(\.\d{1,2})?$/.test(montoTexto)) {
    return mensaje(msg, "Escribe un monto mayor que 0 (máximo 2 decimales).");
  }
  if (semanal) {
    if (!Number.isInteger(diaSemana) || diaSemana < 1 || diaSemana > 7) return mensaje(msg, "Elige el día de la semana.");
  } else if (!Number.isInteger(dia) || dia < 1 || dia > 31) {
    return mensaje(msg, "El día de pago debe ser del 1 al 31.");
  }

  const datos = {
    descripcion,
    categoria: esIngresoFijo ? "Ingreso" : categoria,
    tipo: esIngresoFijo ? "ingreso" : "gasto",
    monto: Math.round(monto * 100) / 100,
    moneda: $("#fijo-moneda").value === "USD" ? "USD" : "PEN",
    frecuencia: semanal ? "semanal" : "mensual",
    dia_semana: semanal ? diaSemana : null,
    dia_pago: semanal ? 1 : dia, // en los semanales no se usa
  };
  const mesActual = aISO(primerDiaDelMes(new Date()));

  await conBotonOcupado(botonEnvio(ev), async () => {
    let id = estado.editandoFijo;
    if (id) {
      const { error } = await sb.from("fijos").update(datos).eq("id", id);
      if (error) return mensaje(msg, traducirError(error));
    } else {
      const { data, error } = await sb.from("fijos")
        .insert({ ...datos, hogar_id: estado.hogar.id, creado_por: estado.usuario.id })
        .select("id").single();
      if (error) return mensaje(msg, traducirError(error));
      id = data.id;
    }
    // Rehace los pagos pendientes desde este mes con los datos nuevos.
    const { error: errSync } = await sb.rpc("sincronizar_fijo", { p_fijo: id, p_mes_actual: mesActual });
    if (errSync) return mensaje(msg, traducirError(errSync));

    cerrarFormFijo();
    await Promise.all([cargarFijos(), cargarDatosMes()]);
  });
}

/** Movimientos del mes, filtrados por persona si se eligió una. */
function movsVisibles() {
  return estado.persona ? estado.movimientos.filter((m) => m.creado_por === estado.persona) : estado.movimientos;
}

const NOMBRE_MONEDA = { PEN: "soles (S/)", USD: "dólares ($)" };

function renderAvisos() {
  // Moneda: el selector solo filtra, no convierte.
  const otra = estado.moneda === "PEN" ? "USD" : "PEN";
  const enOtra = movsVisibles().filter((m) => m.moneda === otra).length;
  $("#aviso-moneda").innerHTML = `Montos en <strong>${NOMBRE_MONEDA[estado.moneda]}</strong>. `
    + (enOtra
      ? `Hay ${enOtra} ${enOtra === 1 ? "movimiento" : "movimientos"} en ${NOMBRE_MONEDA[otra]} que no se suman aquí (no se convierten): cambia la moneda arriba para verlos.`
      : "Los montos en otra moneda no se convierten.");

  // Persona
  const aviso = $("#aviso-persona");
  aviso.hidden = !estado.persona;
  if (estado.persona) {
    aviso.innerHTML = `Mostrando solo lo registrado por <strong>${escaparHTML(estado.nombres[estado.persona] || "")}</strong>.
      «Falta pagar» y «Dinero libre» siguen siendo de todo el hogar.`;
  }
}

function renderResumen() {
  const enMoneda = (lista) => lista.filter((x) => x.moneda === estado.moneda);
  const suma = (lista) => lista.reduce((t, x) => t + Number(x.monto), 0);
  renderAvisos();

  const movs = enMoneda(movsVisibles());
  const ingresos = suma(movs.filter((m) => m.tipo === "ingreso"));
  const egresos = suma(movs.filter((m) => m.tipo === "egreso"));
  const pendientes = suma(enMoneda(estado.pendientes));
  const saldo = ingresos - egresos;
  // El dinero libre siempre es del hogar completo (aunque se filtre por persona).
  const todos = enMoneda(estado.movimientos);
  const saldoHogar = suma(todos.filter((m) => m.tipo === "ingreso")) - suma(todos.filter((m) => m.tipo === "egreso"));
  const libre = saldoHogar - pendientes;

  $("#res-ingresos").textContent = dinero(ingresos);
  $("#res-egresos").textContent = dinero(egresos);
  $("#res-pendientes").textContent = dinero(pendientes);
  const porCobrar = suma(enMoneda(estado.porCobrar || []));
  $("#res-por-cobrar").textContent = dinero(porCobrar);
  $("#linea-por-cobrar").hidden = porCobrar <= 0;
  pintarConSigno($("#res-saldo"), saldo);
  pintarConSigno($("#res-libre"), libre);

  // Gastos fijos y variables + total por categoría.
  const gastos = movs.filter((m) => m.tipo === "egreso");
  const totalFijos = suma(gastos.filter((m) => m.clase === "fijo"));
  const totalVariables = suma(gastos.filter((m) => m.clase !== "fijo"));
  $("#res-fijos").textContent = dinero(totalFijos);
  $("#res-variables").textContent = dinero(totalVariables);
  const pctFijos = egresos > 0 ? (totalFijos / egresos) * 100 : 0;
  $("#fv-fijos").style.width = pctFijos + "%";
  $("#fv-variables").style.width = (egresos > 0 ? 100 - pctFijos : 0) + "%";

  renderUltimos();

  const porCategoria = {};
  for (const m of gastos) {
    const clave = m.categoria.trim().toLowerCase();
    porCategoria[clave] ??= { nombre: m.categoria.trim(), clase: m.clase, total: 0 };
    porCategoria[clave].total += Number(m.monto);
  }
  const categorias = Object.values(porCategoria).sort((a, b) => b.total - a.total);
  $("#res-categorias").innerHTML = categorias.length
    ? categorias.map((c) => {
      const pct = egresos > 0 ? Math.round((c.total / egresos) * 100) : 0;
      return `<li>
        <div class="cat-fila">
          <span><strong>${escaparHTML(c.nombre)}</strong> <span class="etiqueta">${c.clase === "fijo" ? "Fijo" : "Variable"}</span></span>
          <span>${escaparHTML(dinero(c.total))} <small class="muted">${pct}%</small></span>
        </div>
        <div class="barra"><span style="width:${pct}%"></span></div>
      </li>`;
    }).join("")
    : `<li class="muted">Sin gastos este mes.</li>`;
}

const ICONOS_CATEGORIA = {
  mercado: "🛒", supermercado: "🛒", comida: "🍽️", café: "☕", cafe: "☕", delivery: "🛵", taxi: "🚕",
  transporte: "🚌", luz: "💡", agua: "💧", internet: "🌐", alquiler: "🏠", deudas: "🏦", salud: "💊",
  entretenimiento: "🎬", snacks: "🍪", teléfono: "📱", telefono: "📱", gas: "🔥", educación: "📚", ropa: "👕",
};

/** "Hace 5 min", "Hace 3 h", "Ayer", o la fecha. */
function haceCuanto(iso) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return "Ahora";
  if (min < 60) return `Hace ${min} min`;
  if (min < 24 * 60) return `Hace ${Math.round(min / 60)} h`;
  if (min < 48 * 60) return "Ayer";
  return new Date(iso).toLocaleDateString("es-PE", { day: "numeric", month: "short" });
}

/** Últimos 5 movimientos registrados (en el mes visto), con quién y cuándo. */
function renderUltimos() {
  const ultimos = [...movsVisibles()]
    .sort((a, b) => String(b.creado_en).localeCompare(String(a.creado_en)))
    .slice(0, 5);
  $("#res-ultimos").innerHTML = ultimos.length
    ? ultimos.map((m) => {
      const esIngreso = m.tipo === "ingreso";
      const titulo = esIngreso ? (m.fuente || "Ingreso") : m.categoria;
      const ico = esIngreso ? "💰" : (ICONOS_CATEGORIA[m.categoria.trim().toLowerCase()] || "🧾");
      const quien = m.creado_por === estado.usuario.id ? "ti" : (estado.nombres[m.creado_por] || "otra persona").split(" ")[0];
      return `<li>
        <span class="ico" aria-hidden="true">${ico}</span>
        <span class="info"><strong>${escaparHTML(titulo)}</strong>
          <small>${escaparHTML(haceCuanto(m.creado_en))} por ${escaparHTML(quien)}</small></span>
        <span class="monto ${esIngreso ? "positivo" : ""}">${esIngreso ? "+" : ""}${escaparHTML(dinero(m.monto, m.moneda))}</span>
      </li>`;
    }).join("")
    : `<li class="muted">No hay movimientos este mes.</li>`;
}

function pintarConSigno(el, valor) {
  el.textContent = dinero(valor);
  el.className = valor < 0 ? "negativo" : "positivo";
}

function renderMovimientos() {
  const f = estado.filtro;
  const texto = (estado.buscar || "").trim().toLowerCase();
  const categoriaDe = (m) => (m.tipo === "ingreso" ? "Ingreso" : m.categoria.trim());

  // Opciones del filtro de categoría (las que hay este mes), sin perder la elegida.
  const cats = [...new Set(movsVisibles().map(categoriaDe))].sort((a, b) => a.localeCompare(b, "es"));
  if (estado.filtroCat && !cats.includes(estado.filtroCat)) estado.filtroCat = "";
  $("#filtro-cat").innerHTML = `<option value="">Todas</option>` +
    cats.map((c) => `<option value="${escaparHTML(c)}">${escaparHTML(c)}</option>`).join("");
  $("#filtro-cat").value = estado.filtroCat || "";

  const lista = movsVisibles().filter((m) => {
    if (estado.filtroCat && categoriaDe(m) !== estado.filtroCat) return false;
    if (texto && ![m.categoria, m.fuente, m.nota].some((v) => (v || "").toLowerCase().includes(texto))) return false;
    if (f === "todos") return true;
    if (f === "fijo") return m.tipo === "egreso" && m.clase === "fijo";
    if (f === "variable") return m.tipo === "egreso" && m.clase !== "fijo";
    return m.tipo === f;
  });

  // Total de lo que se ve (en la moneda elegida)
  const enMon = lista.filter((m) => m.moneda === estado.moneda);
  const sum = (t) => enMon.filter((m) => m.tipo === t).reduce((s, m) => s + Number(m.monto), 0);
  $("#historial-total").textContent = lista.length
    ? `${lista.length} ${lista.length === 1 ? "movimiento" : "movimientos"} · Ingresos ${dinero(sum("ingreso"))} · Gastos ${dinero(sum("egreso"))}`
    : "";

  if (!lista.length) {
    const vacio = texto || estado.filtroCat ? "Nada coincide con la búsqueda."
      : estado.persona ? "Esta persona no registró movimientos de este tipo este mes."
        : "No hay movimientos este mes.";
    $("#lista-mov").innerHTML = `<li class="vacio">${vacio}</li>`;
    $("#tabla-mov tbody").innerHTML = `<tr><td colspan="7" class="vacio">${vacio}</td></tr>`;
    return;
  }

  $("#lista-mov").innerHTML = lista.map(itemMovHTML).join("");
  $("#tabla-mov tbody").innerHTML = lista.map(filaMovHTML).join("");
}

/** Fila de la tabla de movimientos (computadora). */
function filaMovHTML(m) {
  const esIngreso = m.tipo === "ingreso";
  const cat = esIngreso ? (m.fuente || "Ingreso") : m.categoria;
  const ico = esIngreso ? "💰" : (ICONOS_CATEGORIA[m.categoria.trim().toLowerCase()] || "🧾");
  const quien = estado.nombres[m.creado_por] || "—";
  const [a, mes, d] = m.fecha.split("-");
  const etiqueta = esIngreso ? "Ingreso" : m.clase === "fijo" ? "Fijo" : "Gasto";
  return `<tr>
    <td class="num">${d}/${mes}/${a}</td>
    <td><span class="cat-ico" aria-hidden="true">${ico}</span>${escaparHTML(cat)}</td>
    <td class="detalle-celda">${escaparHTML(m.nota || (esIngreso ? "" : ""))}</td>
    <td><span class="avatar mini" aria-hidden="true">${escaparHTML(iniciales(quien))}</span>${escaparHTML(m.creado_por === estado.usuario.id ? "Tú" : quien.split(" ")[0])}</td>
    <td><span class="tipo-badge ${esIngreso ? "ingreso" : "gasto"}">${etiqueta}</span></td>
    <td class="num monto-celda ${esIngreso ? "positivo" : ""}">${esIngreso ? "+" : ""}${escaparHTML(dinero(m.monto, m.moneda))}</td>
    <td class="acciones-celda">
      <button type="button" class="solo-editor" data-editar="${escaparHTML(m.id)}" aria-label="Editar">✏️</button>
      <button type="button" class="solo-admin" data-borrar="${escaparHTML(m.id)}" aria-label="Borrar">🗑️</button>
    </td>
  </tr>`;
}

/** HTML de un movimiento (lista de Movimientos y detalle del calendario). */
function itemMovHTML(m) {
  {
    const esIngreso = m.tipo === "ingreso";
    const titulo = esIngreso ? (m.fuente || "Ingreso") : m.categoria;
    const quien = estado.nombres[m.creado_por] || "otra persona";
    const etiquetas = [
      esIngreso ? "Ingreso" : (m.clase === "fijo" ? "Fijo" : "Variable"),
    ].map((t) => `<span class="etiqueta">${t}</span>`).join("");

    return `<li>
      <div class="mov-fila">
        <div>
          <div class="mov-titulo">${escaparHTML(titulo)}</div>
          <div class="mov-meta">${escaparHTML(fechaCorta(m.fecha))} · ${etiquetas}</div>
          ${m.nota ? `<div class="mov-meta">${escaparHTML(m.nota)}</div>` : ""}
          <div class="mov-meta">Registró: ${escaparHTML(quien)}</div>
        </div>
        <div class="mov-monto ${esIngreso ? "positivo" : "negativo"}">
          ${esIngreso ? "+" : "−"}${escaparHTML(dinero(m.monto, m.moneda))}
        </div>
      </div>
      <div class="mov-acciones">
        <button type="button" class="solo-editor" data-editar="${escaparHTML(m.id)}">Editar</button>
        <button type="button" class="solo-admin borrar" data-borrar="${escaparHTML(m.id)}">Borrar</button>
      </div>
    </li>`;
  }
}

function aplicarFiltro(filtro) {
  estado.filtro = filtro;
  $$(".filtros button").forEach((x) => x.classList.toggle("activo", x.dataset.filtro === filtro));
  renderMovimientos();
}

// ---------- Registro rápido: categorías y fuentes frecuentes ----------
const claveHistorial = () => "historial-" + estado.usuario.id;
// Sugerencias de gastos variables (los fijos se pagan desde el Calendario).
const CATEGORIAS_BASE = ["Mercado", "Comida", "Transporte", "Café", "Delivery", "Taxi"];
const FUENTES_BASE = ["Sueldo", "Negocio", "Otros"];

/** Historial en este dispositivo: cuántas veces se usó cada categoría. */
function leerHistorial() {
  try {
    const h = JSON.parse(localStorage.getItem(claveHistorial())) || {};
    return { cats: h.cats || {}, fuentes: h.fuentes || {}, ultimaCat: h.ultimaCat || "", ultimaFuente: h.ultimaFuente || "" };
  } catch { return { cats: {}, fuentes: {}, ultimaCat: "", ultimaFuente: "" }; }
}

function anotarHistorial(datos) {
  const h = leerHistorial();
  if (datos.tipo === "ingreso") {
    const k = datos.fuente;
    h.fuentes[k] = (h.fuentes[k] || 0) + 1;
    h.ultimaFuente = k;
  } else {
    const k = datos.categoria;
    const previo = h.cats[k] || { n: 0 };
    h.cats[k] = { n: previo.n + 1, clase: datos.clase };
    h.ultimaCat = k;
  }
  localStorage.setItem(claveHistorial(), JSON.stringify(h));
}

/** Arma los botones: la última usada primero, luego las más usadas, y si faltan, las básicas. */
function listaRapida(conteo, ultima, base, max = 6) {
  const porUso = Object.entries(conteo).sort((a, b) => (b[1].n ?? b[1]) - (a[1].n ?? a[1])).map(([k]) => k);
  const vistos = new Set();
  return [ultima, ...porUso, ...base]
    .filter((k) => k && !vistos.has(k.toLowerCase()) && vistos.add(k.toLowerCase()))
    .slice(0, max);
}

function renderChips() {
  const h = leerHistorial();
  const chip = (texto, tipo, esUltima) =>
    `<button type="button" class="${esUltima ? "ultima" : ""}" data-chip-${tipo}="${escaparHTML(texto)}"
      title="${esUltima ? "La última que usaste" : ""}">${esUltima ? "↺ " : ""}${escaparHTML(texto)}</button>`;
  $("#chips-categoria").innerHTML = listaRapida(h.cats, h.ultimaCat, CATEGORIAS_BASE)
    .map((c) => chip(c, "cat", c === h.ultimaCat)).join("");
  $("#chips-fuente").innerHTML = listaRapida(h.fuentes, h.ultimaFuente, FUENTES_BASE, 4)
    .map((f) => chip(f, "fuente", f === h.ultimaFuente)).join("");
  marcarChips();
}

/** Resalta el chip que coincide con lo escrito. */
function marcarChips() {
  const cat = $("#mov-categoria").value.trim().toLowerCase();
  const fuente = $("#mov-fuente").value.trim().toLowerCase();
  $$("[data-chip-cat]").forEach((b) => b.classList.toggle("elegido", b.dataset.chipCat.toLowerCase() === cat));
  $$("[data-chip-fuente]").forEach((b) => b.classList.toggle("elegido", b.dataset.chipFuente.toLowerCase() === fuente));
}

// ---------- Formulario de movimiento ----------
function elegirTipo(tipo) {
  estado.tipoMov = tipo;
  $$("#form-mov .selector-tipo button").forEach((b) => b.classList.toggle("activo", b.dataset.tipo === tipo));
  $(".solo-ingreso").hidden = tipo !== "ingreso";
  $(".solo-egreso").hidden = tipo !== "egreso";
}

const esEscritorio = () => window.matchMedia("(min-width: 1024px)").matches;

/** En computadora el formulario de Registro siempre está a la vista (vacío, listo para usar). */
function asegurarFormEscritorio() {
  if (!esEscritorio() || estado.rol === "lector" || !$("#form-mov").hidden) return;
  llenarFormMov(null);
  $("#form-mov").hidden = false;
}

let tokenFormMov = 0;

function abrirFormMov(mov = null) {
  tokenFormMov++;
  llenarFormMov(mov);
  const form = $("#form-mov");
  const yaVisible = !form.hidden;
  form.classList.remove("saliendo", "vaciando");
  form.hidden = false; // antes de cambiar de pestaña, para que no se vacíe
  cambiarTab("movimientos");
  if (yaVisible) entrarSuave(form); // en computadora ya estaba a la vista: un pequeño destello
  irAlFormulario(form);
  $("#mov-monto").focus({ preventScroll: true });
}

function llenarFormMov(mov) {
  const form = $("#form-mov");
  form.reset();
  mensaje($("#mov-mensaje"), "");
  estado.editando = mov ? mov.id : null;
  $("#mov-titulo").textContent = mov ? "Editar movimiento" : "Nuevo movimiento";

  if (mov) {
    elegirTipo(mov.tipo);
    $("#mov-monto").value = mov.monto;
    $("#mov-moneda").value = mov.moneda;
    $("#mov-fecha").value = mov.fecha;
    $("#mov-fuente").value = mov.fuente || "";
    $("#mov-categoria").value = mov.tipo === "egreso" ? mov.categoria : "";
    $("#mov-nota").value = mov.nota || "";
  } else {
    elegirTipo("egreso");
    $("#mov-moneda").value = estado.moneda;
    // Por defecto: hoy si se está viendo el mes actual; si no, el día 1 del mes que se ve.
    const hoy = new Date();
    $("#mov-fecha").value = aISO(primerDiaDelMes(hoy).getTime() === estado.mes.getTime() ? hoy : estado.mes);
  }

  renderChips();
}

function cerrarFormMov() {
  estado.editando = null;
  if (esEscritorio() && estado.rol !== "lector") {
    // En computadora queda a la vista: se vacía con un fundido suave.
    const form = $("#form-mov");
    const turno = ++tokenFormMov; // si mientras tanto se abre otro "Editar", no se pisa
    form.classList.add("vaciando");
    setTimeout(() => {
      form.classList.remove("vaciando");
      if (turno !== tokenFormMov) return;
      llenarFormMov(null);
      entrarSuave(form);
    }, 140);
    return;
  }
  ocultarSuave($("#form-mov"));
}

/** Clase del movimiento que se está editando (o null si es uno nuevo). */
function claseAlEditar() {
  if (!estado.editando) return null;
  return estado.movimientos.find((m) => m.id === estado.editando)?.clase || null;
}

/** Lee y valida el formulario. Devuelve { datos } o { error }. */
function leerFormMov() {
  const tipo = estado.tipoMov;
  const montoTexto = $("#mov-monto").value.trim().replace(",", ".");
  const monto = Number(montoTexto);
  const fecha = $("#mov-fecha").value;
  const nota = $("#mov-nota").value.trim();

  if (!montoTexto || !Number.isFinite(monto) || monto <= 0) return { error: "Escribe un monto mayor que 0." };
  if (monto > 9999999999) return { error: "El monto es demasiado grande." };
  if (!/^\d+(\.\d{1,2})?$/.test(montoTexto)) return { error: "Usa como máximo 2 decimales." };
  if (!fechaValida(fecha)) return { error: "Elige una fecha válida." };

  const datos = {
    tipo,
    monto: Math.round(monto * 100) / 100,
    moneda: $("#mov-moneda").value === "USD" ? "USD" : "PEN",
    fecha,
    nota: nota || null,
  };

  if (tipo === "ingreso") {
    const fuente = $("#mov-fuente").value.trim();
    if (!fuente) return { error: "Escribe de dónde viene el ingreso (ej.: Sueldo)." };
    Object.assign(datos, { fuente, categoria: "Ingreso", clase: null, es_hormiga: false });
  } else {
    const categoria = $("#mov-categoria").value.trim();
    if (!categoria) return { error: "Escribe la categoría del gasto (ej.: Comida)." };
    Object.assign(datos, {
      categoria,
      fuente: null,
      // Lo que se registra a mano es variable; un gasto fijo pagado desde el Calendario lo sigue siendo al editarlo.
      clase: claseAlEditar() === "fijo" ? "fijo" : "variable",
      es_hormiga: false,
    });
  }
  return { datos };
}

async function guardarMov(ev) {
  ev.preventDefault();
  const msg = $("#mov-mensaje");
  const { datos, error } = leerFormMov();
  if (error) return mensaje(msg, error);

  await conBotonOcupado(botonEnvio(ev), async () => {
    const consulta = estado.editando
      ? sb.from("movimientos").update(datos).eq("id", estado.editando)
      : sb.from("movimientos").insert({ ...datos, hogar_id: estado.hogar.id, creado_por: estado.usuario.id });
    const { error: err } = await consulta;
    if (err) return mensaje(msg, traducirError(err));
    anotarHistorial(datos); // para sugerir esta categoría la próxima vez

    // Si se guardó en otro mes, saltar a ese mes para verlo.
    const [a, m] = datos.fecha.split("-").map(Number);
    estado.mes = new Date(a, m - 1, 1);
    cerrarFormMov();
    await cargarDatosMes();
  });
}

// =====================================================================
// Deudas e hipotecas
// =====================================================================
async function cargarDeudas() {
  const { data, error } = await sb.from("deudas").select("*")
    .eq("hogar_id", estado.hogar.id)
    .order("creado_en");
  if (error) {
    $("#lista-deudas").innerHTML = `<li class="vacio">${escaparHTML(traducirError(error))}</li>`;
    return;
  }
  estado.deudas = data;
  renderDeudas();
}

function renderDeudas() {
  const activas = estado.deudas.filter((d) => d.cuotas_pagadas < d.cuotas_totales && d.moneda === estado.moneda);
  const falta = activas.reduce((t, d) => t + (d.cuotas_totales - d.cuotas_pagadas) * Number(d.cuota), 0);
  const cuotasMes = activas.reduce((t, d) => t + Number(d.cuota), 0);
  $("#deu-falta").textContent = dinero(falta);
  $("#deu-cuotas").textContent = dinero(cuotasMes);

  const lista = $("#lista-deudas");
  if (!estado.deudas.length) {
    lista.innerHTML = `<li class="vacio">No tienes deudas registradas.</li>`;
    return;
  }

  lista.innerHTML = estado.deudas.map((d) => {
    const restantes = d.cuotas_totales - d.cuotas_pagadas;
    const pct = Math.min(100, Math.round((d.cuotas_pagadas / d.cuotas_totales) * 100));
    const faltaPagar = restantes * Number(d.cuota);
    // Última cuota: mes de inicio + (cuotas que maneja la app − 1).
    const [ai, mi] = d.mes_inicio.split("-").map(Number);
    const fin = new Date(ai, mi - 1 + (d.cuotas_totales - d.cuotas_previas - 1), 1);
    const finTexto = fin.toLocaleDateString("es-PE", { month: "long", year: "numeric" });

    return `<li>
      <div class="mov-fila">
        <div class="mov-titulo">${escaparHTML(d.nombre)}</div>
        <div class="mov-monto">${escaparHTML(dinero(d.monto_total, d.moneda))}</div>
      </div>
      <div class="barra grande"><span style="width:${pct}%"></span></div>
      <div class="mov-meta"><strong>${d.cuotas_pagadas} de ${d.cuotas_totales} cuotas</strong> pagadas (${pct}%)</div>
      ${restantes === 0
        ? `<p class="terminada">🎉 ¡Deuda terminada!</p>`
        : `<div class="deuda-datos">
            <div><span>Cuota mensual</span><strong>${escaparHTML(dinero(d.cuota, d.moneda))}</strong></div>
            <div><span>Día de pago</span><strong>${d.dia_pago} de cada mes</strong></div>
            <div><span>Cuotas restantes</span><strong>${restantes}</strong></div>
            <div><span>Falta pagar (aprox.)</span><strong class="negativo">${escaparHTML(dinero(faltaPagar, d.moneda))}</strong></div>
            <div><span>Tasa anual</span><strong>${Number(d.tasa)}%</strong></div>
            <div><span>Terminas aprox.</span><strong>${escaparHTML(finTexto)}</strong></div>
          </div>`}
      <div class="mov-acciones">
        <button type="button" class="solo-editor" data-editar-deuda="${escaparHTML(d.id)}">Editar</button>
        <button type="button" class="solo-admin borrar" data-eliminar-deuda="${escaparHTML(d.id)}">Eliminar</button>
      </div>
    </li>`;
  }).join("");
}

function abrirFormDeuda(deuda = null) {
  const form = $("#form-deuda");
  form.reset();
  mensaje($("#deuda-mensaje"), "");
  estado.editandoDeuda = deuda ? deuda.id : null;
  $("#deuda-titulo").textContent = deuda ? "Editar deuda" : "Nueva deuda";
  $("#deuda-inicio-campo").hidden = !!deuda; // el mes de inicio solo se elige al crear
  $("#deuda-moneda").value = deuda ? deuda.moneda : estado.moneda;
  if (deuda) {
    $("#deuda-nombre").value = deuda.nombre;
    $("#deuda-total").value = deuda.monto_total;
    $("#deuda-cuota").value = deuda.cuota;
    $("#deuda-tasa").value = deuda.tasa;
    $("#deuda-totales").value = deuda.cuotas_totales;
    $("#deuda-previas").value = deuda.cuotas_previas;
    $("#deuda-dia").value = deuda.dia_pago;
  }
  form.classList.remove("saliendo");
  form.hidden = false;
  irAlFormulario(form);
  $("#deuda-nombre").focus({ preventScroll: true });
}

function cerrarFormDeuda() {
  ocultarSuave($("#form-deuda"));
  estado.editandoDeuda = null;
}

/** Convierte un texto en monto válido (>0, máx. 2 decimales) o devuelve null. */
function leerMonto(texto) {
  const t = String(texto).trim().replace(",", ".");
  const n = Number(t);
  if (!t || !/^\d+(\.\d{1,2})?$/.test(t) || !Number.isFinite(n) || n <= 0 || n > 9999999999) return null;
  return Math.round(n * 100) / 100;
}

async function guardarDeuda(ev) {
  ev.preventDefault();
  const msg = $("#deuda-mensaje");
  const nombre = $("#deuda-nombre").value.trim();
  const total = leerMonto($("#deuda-total").value);
  const cuota = leerMonto($("#deuda-cuota").value);
  const tasaTexto = $("#deuda-tasa").value.trim().replace(",", ".");
  const tasa = tasaTexto === "" ? 0 : Number(tasaTexto);
  const totales = Number($("#deuda-totales").value);
  const previas = Number($("#deuda-previas").value || 0);
  const dia = Number($("#deuda-dia").value);

  if (!nombre) return mensaje(msg, "Escribe un nombre (ej.: Hipoteca BCP).");
  if (total === null) return mensaje(msg, "Escribe el monto total (mayor que 0, máximo 2 decimales).");
  if (cuota === null) return mensaje(msg, "Escribe la cuota mensual (mayor que 0, máximo 2 decimales).");
  if (!Number.isFinite(tasa) || tasa < 0 || tasa > 999) return mensaje(msg, "La tasa debe ser un número de 0 a 999.");
  if (!Number.isInteger(totales) || totales < 1 || totales > 1200) return mensaje(msg, "El número de cuotas debe ser de 1 a 1200.");
  if (!Number.isInteger(previas) || previas < 0 || previas > totales) return mensaje(msg, "Las cuotas ya pagadas no pueden ser más que el total.");
  if (!Number.isInteger(dia) || dia < 1 || dia > 31) return mensaje(msg, "El día de pago debe ser del 1 al 31.");

  const datos = {
    nombre, monto_total: total, cuota, tasa,
    cuotas_totales: totales, cuotas_previas: previas, dia_pago: dia,
    moneda: $("#deuda-moneda").value === "USD" ? "USD" : "PEN",
  };
  const hoy = new Date();
  const mesActual = aISO(primerDiaDelMes(hoy));

  await conBotonOcupado(botonEnvio(ev), async () => {
    let id = estado.editandoDeuda;
    if (id) {
      const { error } = await sb.from("deudas").update(datos).eq("id", id);
      if (error) return mensaje(msg, traducirError(error));
    } else {
      const inicio = $("#deuda-inicio").value === "siguiente"
        ? new Date(hoy.getFullYear(), hoy.getMonth() + 1, 1)
        : primerDiaDelMes(hoy);
      const { data, error } = await sb.from("deudas")
        .insert({
          ...datos, cuotas_pagadas: previas, mes_inicio: aISO(inicio),
          hogar_id: estado.hogar.id, creado_por: estado.usuario.id,
        })
        .select("id").single();
      if (error) return mensaje(msg, traducirError(error));
      id = data.id;
    }
    const { error: errSync } = await sb.rpc("sincronizar_deuda", { p_deuda: id, p_mes_actual: mesActual });
    if (errSync) return mensaje(msg, traducirError(errSync));

    cerrarFormDeuda();
    await Promise.all([cargarDeudas(), cargarDatosMes()]);
  });
}

// =====================================================================
// Reporte de cuenta: PDF, Excel y respaldo CSV
// =====================================================================
const LIBRERIAS = {
  pdf: [
    "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js",
    "https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js",
  ],
  excel: ["https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js"],
};
const scriptsCargados = {};

/** Carga una librería solo cuando se necesita (así la app abre rápido). */
function cargarScript(url) {
  scriptsCargados[url] ??= new Promise((ok, falla) => {
    const s = document.createElement("script");
    s.src = url;
    s.onload = ok;
    s.onerror = () => { delete scriptsCargados[url]; falla(new Error("No se pudo descargar la librería. Revisa tu internet.")); };
    document.head.appendChild(s);
  });
  return scriptsCargados[url];
}

async function exportar(tipo, boton) {
  const msg = $("#reporte-mensaje");
  mensaje(msg, "");
  await conBotonOcupado(boton, async () => {
    try {
      const textoOriginal = boton.textContent;
      boton.textContent = "Preparando…";
      try {
        if (tipo === "csv") await exportarCSV();
        else {
          for (const url of LIBRERIAS[tipo]) await cargarScript(url);
          const datos = await juntarDatosReporte();
          if (tipo === "pdf") await exportarPDF(datos);
          else await exportarExcel(datos);
        }
      } finally {
        boton.textContent = textoOriginal;
      }
      mensaje(msg, "Listo. Revisa tus descargas.", "ok");
    } catch (e) {
      mensaje(msg, "No se pudo crear el reporte: " + traducirError(e));
    }
  });
}

function descargarArchivo(blob, nombre) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function nombreArchivo(extension) {
  const hogar = estado.hogar.nombre.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "hogar";
  return `reporte-${hogar}-${aISO(estado.mes).slice(0, 7)}.${extension}`;
}

/** Reúne todo lo que va en el reporte del mes visto. */
async function juntarDatosReporte() {
  if (!window.Chart) throw new Error("No se cargó la librería de gráficos.");
  Chart.defaults.font.family = "system-ui, -apple-system, 'Segoe UI', sans-serif";
  const graf = await datosGraficos();
  if (!graf) throw new Error("No se pudieron leer los datos de los gráficos.");

  const moneda = estado.moneda;
  const movs = estado.movimientos;
  const enMoneda = movs.filter((m) => m.moneda === moneda);
  const suma = (l) => l.reduce((t, x) => t + Number(x.monto), 0);
  const ingresos = suma(enMoneda.filter((m) => m.tipo === "ingreso"));
  const gastos = enMoneda.filter((m) => m.tipo === "egreso");
  const egresos = suma(gastos);
  const pendientes = suma(estado.pendientes.filter((p) => p.moneda === moneda));

  const resumen = [
    ["Ingresos", ingresos],
    ["Gastos", egresos],
    ["Saldo del mes (ingresos - gastos)", ingresos - egresos],
    ["Pagos pendientes del mes", pendientes],
    ["Dinero libre (saldo - pendientes)", ingresos - egresos - pendientes],
    ["Gastos fijos", suma(gastos.filter((m) => m.clase === "fijo"))],
    ["Gastos variables", suma(gastos.filter((m) => m.clase !== "fijo"))],
  ];

  const movimientos = [...movs].sort((a, b) => a.fecha.localeCompare(b.fecha)).map((m) => ({
    fecha: m.fecha,
    tipo: m.tipo === "ingreso" ? "Ingreso" : "Gasto",
    detalle: m.tipo === "ingreso" ? (m.fuente || "Ingreso") : m.categoria,
    clase: m.tipo === "ingreso" ? "" : (m.clase === "fijo" ? "Fijo" : "Variable"),
    nota: m.nota || "",
    monto: (m.tipo === "ingreso" ? 1 : -1) * Number(m.monto),
    moneda: m.moneda,
    registro: estado.nombres[m.creado_por] || "",
  }));

  const pagos = estado.pagosMes.map((p) => ({
    fecha: p.fecha_venc, descripcion: p.descripcion, monto: Number(p.monto), moneda: p.moneda,
    estado: estadoPago(p).texto.replace("✓ ", ""),
  }));

  const deudas = estado.deudas.map((d) => {
    const restantes = d.cuotas_totales - d.cuotas_pagadas;
    const [ai, mi] = d.mes_inicio.split("-").map(Number);
    const fin = new Date(ai, mi - 1 + (d.cuotas_totales - d.cuotas_previas - 1), 1);
    return {
      nombre: d.nombre, total: Number(d.monto_total), cuota: Number(d.cuota), tasa: Number(d.tasa),
      cuotas: `${d.cuotas_pagadas} de ${d.cuotas_totales}`, falta: restantes * Number(d.cuota),
      termina: restantes === 0 ? "Terminada" : nombreMesLargo(fin), moneda: d.moneda,
    };
  });

  const presupuestos = calcularPresupuestos().map((p) => ({
    categoria: p.categoria, limite: Number(p.limite), gastado: p.gastado, pct: p.pct, moneda: p.moneda,
    estado: p.nivel === "rojo" ? "Se pasó" : p.nivel === "amarillo" ? "Cerca del límite" : "Bien",
  }));

  const metas = estado.metas.map((m) => ({
    nombre: m.nombre, ahorrado: Number(m.ahorrado), objetivo: Number(m.objetivo),
    pct: Math.min(100, Math.round((Number(m.ahorrado) / Number(m.objetivo)) * 100)),
    fecha: m.fecha_objetivo || "", moneda: m.moneda,
  }));

  const imagenes = definicionesGraficos(graf).map((g) => ({ titulo: g.titulo, url: graficoComoImagen(g) }));

  const seisMeses = graf.meses.map((f, i) => {
    const v = graf.valores[i];
    return [nombreMesLargo(f), v.ing, v.gas, v.ing - v.gas, v.fijo, v.variable];
  });

  return {
    titulo: `Reporte de cuenta - ${nombreMesLargo(estado.mes)}`,
    hogar: estado.hogar.nombre,
    generado: new Date().toLocaleString("es-PE", { dateStyle: "long", timeStyle: "short" }),
    por: estado.usuario.email,
    moneda, resumen, movimientos, pagos, deudas, presupuestos, metas, imagenes, seisMeses,
  };
}

// ---------- PDF ----------
async function exportarPDF(d) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const ancho = doc.internal.pageSize.getWidth();
  const altoPag = doc.internal.pageSize.getHeight();
  const margen = 40;
  const util = ancho - margen * 2;
  const verde = [15, 118, 110];
  // Las fuentes básicas de PDF no tienen emojis ni el signo "−".
  const t = (x) => String(x ?? "").replace(/[−–—]/g, "-").replace(/[^\x00-\xFF]/g, "").trim();
  const $$m = (n, mon) => t(dinero(n, mon));
  let y = 0;

  // Encabezado
  doc.setFillColor(...verde);
  doc.rect(0, 0, ancho, 78, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold").setFontSize(18).text(t(d.titulo), margen, 34);
  doc.setFont("helvetica", "normal").setFontSize(10)
    .text(t(`${d.hogar}  |  Generado el ${d.generado} por ${d.por}`), margen, 56);
  doc.setTextColor(25, 25, 25);
  y = 100;

  const titulo = (texto) => {
    if (y > altoPag - 120) { doc.addPage(); y = margen; }
    doc.setFont("helvetica", "bold").setFontSize(13).setTextColor(...verde).text(t(texto), margen, y);
    doc.setTextColor(25, 25, 25);
    y += 8;
  };
  const tabla = (head, body, opciones = {}) => {
    doc.autoTable({
      startY: y, head: [head.map(t)], body: body.length ? body.map((f) => f.map(t)) : [[t("Sin datos")]],
      margin: { left: margen, right: margen },
      theme: "striped",
      styles: { fontSize: 8.5, cellPadding: 4 },
      headStyles: { fillColor: verde, textColor: 255 },
      ...opciones,
    });
    y = doc.lastAutoTable.finalY + 24;
  };

  titulo(`Resumen (${d.moneda === "USD" ? "dólares" : "soles"})`);
  tabla(["Concepto", "Monto"], d.resumen.map(([k, v]) => [k, $$m(v, d.moneda)]),
    { columnStyles: { 1: { halign: "right", fontStyle: "bold" } }, tableWidth: util * 0.65 });

  // Gráficos (imagen 2:1)
  for (const img of d.imagenes) {
    const alto = util / 2;
    if (y + alto > altoPag - margen) { doc.addPage(); y = margen; }
    doc.addImage(img.url, "JPEG", margen, y, util, alto);
    y += alto + 16;
  }

  titulo("Movimientos del mes");
  tabla(["Fecha", "Tipo", "Categoría / fuente", "Clase", "Nota", "Monto", "Registró"],
    d.movimientos.map((m) => [m.fecha, m.tipo, m.detalle, m.clase, m.nota, $$m(m.monto, m.moneda), m.registro]),
    { columnStyles: { 5: { halign: "right" } }, styles: { fontSize: 7.5, cellPadding: 3 } });

  titulo("Pagos del mes (gastos fijos y cuotas)");
  tabla(["Vence", "Descripción", "Monto", "Estado"],
    d.pagos.map((p) => [p.fecha, p.descripcion, $$m(p.monto, p.moneda), p.estado]),
    { columnStyles: { 2: { halign: "right" } } });

  titulo("Deudas e hipotecas");
  tabla(["Deuda", "Total", "Cuota", "Tasa", "Cuotas pagadas", "Falta pagar", "Termina"],
    d.deudas.map((x) => [x.nombre, $$m(x.total, x.moneda), $$m(x.cuota, x.moneda), x.tasa + "%", x.cuotas, $$m(x.falta, x.moneda), x.termina]),
    { columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 5: { halign: "right" } } });

  titulo("Presupuestos por categoría");
  tabla(["Categoría", "Límite", "Gastado", "%", "Estado"],
    d.presupuestos.map((p) => [p.categoria, $$m(p.limite, p.moneda), $$m(p.gastado, p.moneda), p.pct + "%", p.estado]),
    { columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" } } });

  titulo("Metas de ahorro");
  tabla(["Meta", "Ahorrado", "Objetivo", "Avance", "Fecha objetivo"],
    d.metas.map((m) => [m.nombre, $$m(m.ahorrado, m.moneda), $$m(m.objetivo, m.moneda), m.pct + "%", m.fecha]),
    { columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" } } });

  // Número de página
  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(120);
    doc.text(t(`${d.hogar} - ${d.titulo}`), margen, altoPag - 20);
    doc.text(`Página ${i} de ${paginas}`, ancho - margen, altoPag - 20, { align: "right" });
  }

  doc.save(nombreArchivo("pdf"));
}

// ---------- Excel ----------
async function exportarExcel(d) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Control de gastos";
  wb.created = new Date();
  const VERDE = "FF0F766E";
  const formato = (mon) => (mon === "USD" ? '"$"#,##0.00;[Red]-"$"#,##0.00' : '"S/" #,##0.00;[Red]-"S/" #,##0.00');

  /** Crea una hoja con encabezado verde, filtros y columnas con ancho. */
  const hoja = (nombre, columnas, filas) => {
    const ws = wb.addWorksheet(nombre, { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = columnas.map((c) => ({ header: c.titulo, key: c.clave, width: c.ancho || 16 }));
    ws.getRow(1).eachCell((celda) => {
      celda.font = { bold: true, color: { argb: "FFFFFFFF" } };
      celda.fill = { type: "pattern", pattern: "solid", fgColor: { argb: VERDE } };
      celda.alignment = { vertical: "middle" };
    });
    ws.getRow(1).height = 22;
    for (const f of filas) {
      const fila = ws.addRow(f);
      columnas.forEach((c, i) => {
        if (c.dinero) fila.getCell(i + 1).numFmt = formato(f.moneda);
        if (c.pct) fila.getCell(i + 1).numFmt = "0%";
      });
    }
    if (filas.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columnas.length } };
    return ws;
  };

  // Hoja 1: Resumen + gráficos
  const ws = wb.addWorksheet("Resumen");
  ws.columns = [{ width: 36 }, { width: 18 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }];
  ws.mergeCells("A1:G1");
  ws.getCell("A1").value = d.titulo;
  ws.getCell("A1").font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } };
  ws.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: VERDE } };
  ws.getRow(1).height = 28;
  ws.getCell("A2").value = `${d.hogar} · Generado el ${d.generado} por ${d.por}`;
  ws.getCell("A2").font = { italic: true, color: { argb: "FF666666" } };
  ws.getCell("A4").value = `Resumen (${d.moneda === "USD" ? "dólares" : "soles"})`;
  ws.getCell("A4").font = { bold: true, size: 13 };
  d.resumen.forEach(([k, v], i) => {
    const fila = ws.getRow(5 + i);
    fila.getCell(1).value = k;
    fila.getCell(2).value = Math.round(v * 100) / 100;
    fila.getCell(2).numFmt = formato(d.moneda);
    fila.getCell(2).font = { bold: true };
  });

  let filaImg = 5 + d.resumen.length + 2;
  ws.getCell(`A${filaImg}`).value = "Gráficos";
  ws.getCell(`A${filaImg}`).font = { bold: true, size: 13 };
  filaImg += 1;
  for (const img of d.imagenes) {
    const id = wb.addImage({ base64: img.url, extension: "jpeg" });
    ws.addImage(id, { tl: { col: 0, row: filaImg }, ext: { width: 760, height: 380 } });
    filaImg += 20; // ~380px de alto
  }

  // Datos de los 6 meses (los mismos de los gráficos)
  hoja("Últimos 6 meses", [
    { titulo: "Mes", clave: "mes", ancho: 20 },
    { titulo: "Ingresos", clave: "ing", dinero: true }, { titulo: "Gastos", clave: "gas", dinero: true },
    { titulo: "Saldo", clave: "saldo", dinero: true }, { titulo: "Fijos", clave: "fijo", dinero: true },
    { titulo: "Variables", clave: "variable", dinero: true },
  ], d.seisMeses.map(([mes, ing, gas, saldo, fijo, variable]) => ({ mes, ing, gas, saldo, fijo, variable, moneda: d.moneda })));

  hoja("Movimientos", [
    { titulo: "Fecha", clave: "fecha", ancho: 12 }, { titulo: "Tipo", clave: "tipo", ancho: 10 },
    { titulo: "Categoría / fuente", clave: "detalle", ancho: 22 }, { titulo: "Clase", clave: "clase", ancho: 18 },
    { titulo: "Nota", clave: "nota", ancho: 30 }, { titulo: "Monto", clave: "monto", dinero: true },
    { titulo: "Moneda", clave: "moneda", ancho: 9 }, { titulo: "Registró", clave: "registro", ancho: 30 },
  ], d.movimientos);

  hoja("Pagos del mes", [
    { titulo: "Vence", clave: "fecha", ancho: 12 }, { titulo: "Descripción", clave: "descripcion", ancho: 36 },
    { titulo: "Monto", clave: "monto", dinero: true }, { titulo: "Moneda", clave: "moneda", ancho: 9 },
    { titulo: "Estado", clave: "estado", ancho: 22 },
  ], d.pagos);

  hoja("Deudas", [
    { titulo: "Deuda", clave: "nombre", ancho: 24 }, { titulo: "Total", clave: "total", dinero: true },
    { titulo: "Cuota", clave: "cuota", dinero: true }, { titulo: "Tasa %", clave: "tasa", ancho: 9 },
    { titulo: "Cuotas pagadas", clave: "cuotas", ancho: 15 }, { titulo: "Falta pagar", clave: "falta", dinero: true },
    { titulo: "Termina", clave: "termina", ancho: 20 }, { titulo: "Moneda", clave: "moneda", ancho: 9 },
  ], d.deudas);

  hoja("Presupuestos", [
    { titulo: "Categoría", clave: "categoria", ancho: 22 }, { titulo: "Límite", clave: "limite", dinero: true },
    { titulo: "Gastado", clave: "gastado", dinero: true }, { titulo: "Avance", clave: "avance", pct: true, ancho: 10 },
    { titulo: "Estado", clave: "estado", ancho: 18 }, { titulo: "Moneda", clave: "moneda", ancho: 9 },
  ], d.presupuestos.map((p) => ({ ...p, avance: p.pct / 100 })));

  hoja("Metas", [
    { titulo: "Meta", clave: "nombre", ancho: 24 }, { titulo: "Ahorrado", clave: "ahorrado", dinero: true },
    { titulo: "Objetivo", clave: "objetivo", dinero: true }, { titulo: "Avance", clave: "avance", pct: true, ancho: 10 },
    { titulo: "Fecha objetivo", clave: "fecha", ancho: 15 }, { titulo: "Moneda", clave: "moneda", ancho: 9 },
  ], d.metas.map((m) => ({ ...m, avance: m.pct / 100 })));

  const buffer = await wb.xlsx.writeBuffer();
  descargarArchivo(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), nombreArchivo("xlsx"));
}

// ---------- CSV (respaldo de todos los movimientos) ----------
async function exportarCSV() {
  const { data, error } = await sb.from("movimientos").select("*")
    .eq("hogar_id", estado.hogar.id)
    .order("fecha");
  if (error) throw error;

  // Evita que Excel interprete un texto como fórmula (=, +, -, @).
  const celda = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const cab = ["fecha", "tipo", "categoria", "fuente", "clase", "monto", "moneda", "nota", "registro"];
  const filas = data.map((m) => [
    m.fecha, m.tipo, m.categoria, m.fuente, m.clase,
    Number(m.monto).toFixed(2), m.moneda, m.nota, estado.nombres[m.creado_por] || "",
  ].map((v, i) => (i === 5 ? v : celda(v))).join(";"));

  const csv = "﻿" + [cab.join(";"), ...filas].join("\r\n"); // BOM para que Excel lea tildes
  const hogar = nombreArchivo("csv").replace(/-\d{4}-\d{2}\.csv$/, "");
  descargarArchivo(new Blob([csv], { type: "text/csv;charset=utf-8" }), `${hogar}-respaldo-${aISO(new Date())}.csv`);
}

// =====================================================================
// Ahorrín, el chanchito alcancía: menú, tutorial y asistente
// =====================================================================
function abrirMenuChanchito(abrir) {
  const menu = $("#menu-chanchito");
  const boton = $("#btn-chanchito");
  const mostrar = abrir ?? menu.hidden;
  menu.hidden = !mostrar;
  boton.setAttribute("aria-expanded", String(mostrar));
  if (mostrar) {
    boton.classList.remove("salta");
    void boton.offsetWidth;
    boton.classList.add("salta"); // la moneda cae en la alcancía
    menu.querySelector("button")?.focus({ preventScroll: true });
  }
}

// ---------- Tutorial ----------
const PASOS_TUTORIAL = [
  { titulo: "¡Hola! Soy Ahorrín 🐷", texto: "Te muestro la app en un minuto. Puedes saltarlo cuando quieras y volver a verlo desde mi menú." },
  { tab: "resumen", sel: ".cab-mes .selector-mes", titulo: "Elige el mes", texto: "Con las flechas cambias de mes. Todo lo que ves en la app es del mes elegido." },
  { tab: "resumen", sel: "#res-libre", caja: ".kpi", titulo: "Tu dinero libre", texto: "Es lo que te queda después de pagar lo pendiente del mes. Toca el «?» para ver cómo se calcula." },
  { tab: "resumen", sel: "#tab-resumen [data-ir-nuevo]", titulo: "Registra tus gastos", texto: "Cada gasto o ingreso del día a día (mercado, taxi, una venta…) se anota aquí. Toma segundos." },
  { sel: '.nav-inferior [data-tab="calendario"]', titulo: "Pagos y cobros fijos", texto: "En Calendario están los recibos, el alquiler, las cuotas y tu sueldo. Se repiten solos: solo tocas «Pagar» o «Cobrado»." },
  { sel: '.nav-inferior [data-tab="metas"]', titulo: "Presupuestos y metas", texto: "Pon un límite por categoría (te aviso al llegar al 80%) y ahorra para tus metas." },
  { tab: "resumen", sel: "[data-ir-reporte]", titulo: "Tu reporte del mes", texto: "Descarga el mes en PDF o Excel, con gráficos, para guardarlo o compartirlo." },
  { sel: "#btn-chanchito", titulo: "Aquí me encuentras", texto: "Tócame cuando quieras preguntarme algo de tus gastos, como «¿en qué gasté más?». ¡Listo, a ahorrar!" },
];
let pasoTutorial = 0;
const claveTutorial = () => "tutorial-visto-" + (estado.usuario?.id || "");

function iniciarTutorial() {
  abrirMenuChanchito(false);
  cerrarAsistente();
  pasoTutorial = 0;
  $("#tutorial").hidden = false;
  mostrarPasoTutorial();
}

function cerrarTutorial() {
  $("#tutorial").hidden = true;
  localStorage.setItem(claveTutorial(), "1");
  cambiarTab("resumen");
}

function mostrarPasoTutorial() {
  const paso = PASOS_TUTORIAL[pasoTutorial];
  if (paso.tab) cambiarTab(paso.tab);
  $("#tu-titulo").textContent = paso.titulo;
  $("#tu-cuerpo").textContent = paso.texto;
  $("#tu-paso").textContent = `${pasoTutorial + 1} de ${PASOS_TUTORIAL.length}`;
  $('[data-tu="atras"]').disabled = pasoTutorial === 0;
  $('[data-tu="siguiente"]').textContent = pasoTutorial === PASOS_TUTORIAL.length - 1 ? "¡Empezar!" : "Siguiente";
  // Esperar un cuadro para que la pestaña ya esté dibujada antes de medir.
  requestAnimationFrame(() => {
    ubicarPasoTutorial();
    $('[data-tu="siguiente"]').focus({ preventScroll: true });
  });
}

/** Ilumina el elemento del paso y pone el globo al lado (debajo si cabe, si no arriba). */
function ubicarPasoTutorial() {
  if ($("#tutorial").hidden) return;
  const paso = PASOS_TUTORIAL[pasoTutorial];
  const foco = $("#tu-foco");
  const globo = $("#tu-globo");
  let el = paso.sel ? document.querySelector(paso.sel) : null;
  if (el && paso.caja) el = el.closest(paso.caja) || el;
  const r = el?.getBoundingClientRect();
  const visible = r && r.width > 0 && r.height > 0;

  if (!visible) {
    foco.classList.add("centro");
    foco.removeAttribute("style");
    const g = globo.getBoundingClientRect();
    globo.style.left = `${Math.max(12, (innerWidth - g.width) / 2)}px`;
    globo.style.top = `${Math.max(12, (innerHeight - g.height) / 2)}px`;
    return;
  }

  // Si el elemento está fuera de la pantalla, acercarlo primero.
  if (r.top < altoCabecera() && !el.closest(".cabecera, .nav-inferior") || r.bottom > innerHeight - 80 && !el.closest(".nav-inferior, .btn-chanchito")) {
    el.scrollIntoView({ block: "center" });
    return requestAnimationFrame(ubicarPasoTutorial);
  }

  const margen = 6;
  foco.classList.remove("centro");
  Object.assign(foco.style, {
    left: `${r.left - margen}px`, top: `${r.top - margen}px`,
    width: `${r.width + margen * 2}px`, height: `${r.height + margen * 2}px`,
  });
  const g = globo.getBoundingClientRect();
  const espacioAbajo = innerHeight - r.bottom;
  const top = espacioAbajo > g.height + 24 ? r.bottom + 16 : Math.max(12, r.top - g.height - 16);
  const left = Math.min(Math.max(12, r.left + r.width / 2 - g.width / 2), innerWidth - g.width - 12);
  globo.style.top = `${top}px`;
  globo.style.left = `${left}px`;
}

function moverTutorial(accion) {
  if (accion === "saltar") return cerrarTutorial();
  if (accion === "atras" && pasoTutorial > 0) pasoTutorial--;
  if (accion === "siguiente") {
    if (pasoTutorial === PASOS_TUTORIAL.length - 1) return cerrarTutorial();
    pasoTutorial++;
  }
  mostrarPasoTutorial();
}

/** La primera vez que alguien entra, Ahorrín le muestra la app. */
function tutorialPrimeraVez() {
  if (localStorage.getItem(claveTutorial())) return;
  setTimeout(() => { if (!$("#pantalla-app").hidden) iniciarTutorial(); }, 700);
}

// ---------- Asistente (preguntas sobre los gastos) ----------
const conversacion = []; // { rol: "yo" | "ahorrin", texto }

function abrirAsistente() {
  abrirMenuChanchito(false);
  const panel = $("#panel-asistente");
  panel.hidden = false;
  if (!conversacion.length) {
    agregarMensaje("ahorrin", `¡Hola${estado.miNombre ? ", " + estado.miNombre.split(" ")[0] : ""}! 🐷 Pregúntame lo que quieras sobre los gastos del hogar. Miro los datos de ${nombreMesLargo(estado.mes)} y de los meses anteriores.`, false);
  }
  $("#pa-pregunta").focus({ preventScroll: true });
}

function cerrarAsistente() { $("#panel-asistente").hidden = true; }

function agregarMensaje(rol, texto, guardar = true, clase = "") {
  const div = document.createElement("div");
  div.className = `pa-msg ${rol} ${clase}`;
  div.textContent = texto; // texto plano: nunca se interpreta como HTML
  $("#pa-mensajes").appendChild(div);
  div.scrollIntoView({ block: "end", behavior: menosMovimiento() ? "auto" : "smooth" });
  if (guardar) conversacion.push({ rol, texto });
  return div;
}

/** Resumen de los datos del hogar que lee el asistente (solo lo que la persona ya puede ver). */
async function contextoAsistente() {
  const r2 = (n) => Math.round(Number(n) * 100) / 100;
  const graf = await datosGraficos().catch(() => null);
  const movs = estado.movimientos;
  const porMoneda = (lista, tipo) => {
    const t = {};
    lista.filter((m) => m.tipo === tipo).forEach((m) => { t[m.moneda] = r2((t[m.moneda] || 0) + Number(m.monto)); });
    return t;
  };
  const categorias = {};
  movs.filter((m) => m.tipo === "egreso").forEach((m) => {
    const k = `${m.categoria.trim()} (${m.moneda})`;
    categorias[k] = r2((categorias[k] || 0) + Number(m.monto));
  });
  const datos = {
    hoy: aISO(new Date()),
    hogar: estado.hogar.nombre,
    mes_visto: nombreMesLargo(estado.mes),
    moneda_elegida: estado.moneda,
    personas: Object.values(estado.nombres || {}),
    resumen_mes_visto: {
      ingresos: porMoneda(movs, "ingreso"),
      gastos: porMoneda(movs, "egreso"),
      gastos_por_categoria: categorias,
      pagos_pendientes: estado.pendientes.map((p) => ({ que: p.descripcion, monto: r2(p.monto), moneda: p.moneda, vence: p.fecha_venc })),
      por_cobrar: (estado.porCobrar || []).map((p) => ({ que: p.descripcion, monto: r2(p.monto), moneda: p.moneda, llega: p.fecha_venc })),
    },
    ultimos_6_meses: graf ? graf.meses.map((f, i) => ({
      mes: nombreMesLargo(f), moneda: estado.moneda,
      ingresos: r2(graf.valores[i].ing), gastos: r2(graf.valores[i].gas),
      fijos: r2(graf.valores[i].fijo), variables: r2(graf.valores[i].variable),
    })) : [],
    presupuestos: calcularPresupuestos().map((p) => ({ categoria: p.categoria, limite: r2(p.limite), gastado: r2(p.gastado), porcentaje: p.pct, moneda: p.moneda })),
    metas: estado.metas.map((m) => ({ meta: m.nombre, ahorrado: r2(m.ahorrado), objetivo: r2(m.objetivo), moneda: m.moneda, fecha_objetivo: m.fecha_objetivo })),
    deudas: estado.deudas.map((d) => ({ deuda: d.nombre, cuota: r2(d.cuota), cuotas_pagadas: d.cuotas_pagadas, cuotas_totales: d.cuotas_totales, tasa_anual: Number(d.tasa), moneda: d.moneda })),
    fijos: estado.fijos.map((f) => ({ nombre: f.descripcion, tipo: f.tipo === "ingreso" ? "ingreso" : "gasto", monto: r2(f.monto), moneda: f.moneda, frecuencia: f.frecuencia })),
    movimientos_del_mes: movs.slice(0, 80).map((m) => ({
      fecha: m.fecha, tipo: m.tipo === "ingreso" ? "ingreso" : "gasto",
      que: m.tipo === "ingreso" ? (m.fuente || "Ingreso") : m.categoria,
      monto: r2(m.monto), moneda: m.moneda, nota: (m.nota || "").slice(0, 60),
      registro: (estado.nombres[m.creado_por] || "").split(" ")[0],
    })),
  };
  return JSON.stringify(datos);
}

async function preguntarAsistente(pregunta) {
  pregunta = pregunta.trim();
  if (!pregunta) return;
  $("#pa-sugerencias").hidden = true;
  const historial = conversacion.slice(-6);
  agregarMensaje("yo", pregunta);
  const pensando = agregarMensaje("ahorrin", "Ahorrín está pensando… 🐷", false, "pensando");
  const boton = $("#pa-form button");
  boton.disabled = true;
  try {
    const { data, error } = await sb.functions.invoke("asistente", {
      body: { pregunta, contexto: await contextoAsistente(), historial },
    });
    pensando.remove();
    if (error) {
      // El cuerpo del error trae el mensaje en español que devuelve la función.
      let detalle = "";
      try { detalle = (await error.context?.json())?.error || ""; } catch { /* sin cuerpo */ }
      const noExiste = error.context?.status === 404;
      agregarMensaje("ahorrin", noExiste
        ? "Todavía no me han activado en Supabase. 🐷 Pídele al administrador que siga los pasos de LEEME.md (sección Asistente)."
        : detalle || "No pude responder ahora. Revisa tu internet e intenta de nuevo.", false, "error");
      return;
    }
    agregarMensaje("ahorrin", data?.texto || "No encontré qué responder.");
  } catch (e) {
    pensando.remove();
    agregarMensaje("ahorrin", "No pude responder ahora. Revisa tu internet e intenta de nuevo.", false, "error");
  } finally {
    boton.disabled = false;
    $("#pa-pregunta").focus({ preventScroll: true });
  }
}

function conectarChanchito() {
  $("#btn-chanchito").addEventListener("click", () => {
    if (!$("#panel-asistente").hidden) { cerrarAsistente(); return; }
    abrirMenuChanchito();
  });
  $$("[data-ver-tutorial]").forEach((b) => b.addEventListener("click", iniciarTutorial));
  $$("[data-abrir-asistente]").forEach((b) => b.addEventListener("click", abrirAsistente));
  $("[data-cerrar-asistente]").addEventListener("click", cerrarAsistente);
  $("#pa-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const input = $("#pa-pregunta");
    const texto = input.value;
    input.value = "";
    preguntarAsistente(texto);
  });
  $("#pa-sugerencias").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-pregunta]");
    if (b) preguntarAsistente(b.dataset.pregunta);
  });
  $("#tutorial").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-tu]");
    if (b) moverTutorial(b.dataset.tu);
  });
  // Cerrar menú al tocar fuera; teclado en el tutorial.
  document.addEventListener("click", (ev) => {
    if (!$("#menu-chanchito").hidden && !ev.target.closest("#menu-chanchito, #btn-chanchito")) abrirMenuChanchito(false);
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    if (!$("#tutorial").hidden) cerrarTutorial();
    else if (!$("#panel-asistente").hidden) cerrarAsistente();
    else abrirMenuChanchito(false);
  });
  window.addEventListener("resize", ubicarPasoTutorial);
}

// =====================================================================
// Eventos (botones y formularios)
// =====================================================================
function conectarEventos() {
  conectarChanchito();
  // --- Login ---
  $("#form-login").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const msg = $("#login-mensaje");
    const email = $("#login-email").value.trim();
    const clave = $("#login-clave").value;
    if (!emailValido(email)) return mensaje(msg, "Escribe un correo válido.");
    if (!clave) return mensaje(msg, "Escribe tu contraseña.");

    await conBotonOcupado(botonEnvio(ev), async () => {
      mensaje(msg, "");
      const { error } = await sb.auth.signInWithPassword({ email, password: clave });
      if (error) mensaje(msg, traducirError(error));
    });
  });

  // --- Ir a "Crear cuenta" y volver (con #registro, así el botón Atrás del celular funciona) ---
  $("#btn-registro").addEventListener("click", () => { location.hash = "registro"; });
  $$("[data-ir-login]").forEach((b) => b.addEventListener("click", () => {
    if (location.hash === "#registro") history.back(); else mostrarPantallaSinSesion();
  }));
  window.addEventListener("hashchange", () => { if (!estado.usuario && !estado.recuperando) mostrarPantallaSinSesion(); });

  // --- Mostrar/ocultar contraseña (botón 👁) ---
  $$("[data-ver-clave]").forEach((b) => b.addEventListener("click", () => {
    const input = document.getElementById(b.dataset.verClave);
    const ver = input.type === "password";
    input.type = ver ? "text" : "password";
    b.setAttribute("aria-pressed", String(ver));
    b.setAttribute("aria-label", ver ? "Ocultar contraseña" : "Mostrar contraseña");
  }));

  // --- Medidor de seguridad y "las contraseñas coinciden" ---
  $$("[data-medidor]").forEach((medidor) => {
    const input = document.getElementById(medidor.dataset.medidor);
    input.addEventListener("input", () => actualizarMedidor(medidor));
  });
  $$("[data-coincide]").forEach((aviso) => {
    const a = document.getElementById(aviso.dataset.coincide);
    const b = document.getElementById(aviso.dataset.con);
    const revisar = () => actualizarCoincide(aviso, a.value, b.value);
    a.addEventListener("input", revisar);
    b.addEventListener("input", revisar);
  });
  $("#reg-email").addEventListener("input", () => actualizarMedidor($('[data-medidor="reg-clave"]')));

  // --- Crear cuenta ---
  $("#form-registro").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const msg = $("#reg-mensaje");
    const email = $("#reg-email").value.trim();
    const clave = $("#reg-clave").value;
    const clave2 = $("#reg-clave2").value;
    const nombre = leerNombre($("#reg-nombres").value, $("#reg-apellidos").value);
    if (nombre.error) return mensaje(msg, nombre.error);
    if (!emailValido(email)) return mensaje(msg, "Escribe un correo válido.");
    const error = problemaClave(clave, clave2, email);
    if (error) return mensaje(msg, error);

    await conBotonOcupado(botonEnvio(ev), async () => {
      mensaje(msg, "");
      const { data, error: err } = await sb.auth.signUp({
        email,
        password: clave,
        options: {
          emailRedirectTo: location.origin + location.pathname,
          // Se guarda en la cuenta y se copia al hogar cuando entre.
          data: {
            nombres: nombre.nombres,
            apellidos: nombre.apellidos,
            nombre_completo: `${nombre.nombres} ${nombre.apellidos}`,
          },
        },
      });
      if (err) return mensaje(msg, traducirError(err));
      if (!data.session) {
        $("#registro-listo-email").textContent = email;
        $("#form-registro").hidden = true;
        $("#registro-listo").hidden = false;
        $("#login-email").value = email;
      }
    });
  });

  // --- Olvidé mi contraseña ---
  $("#btn-olvide").addEventListener("click", async (ev) => {
    const msg = $("#login-mensaje");
    const email = $("#login-email").value.trim();
    if (!emailValido(email)) return mensaje(msg, "Escribe tu correo arriba y vuelve a tocar «Olvidé mi contraseña».");

    await conBotonOcupado(ev.currentTarget, async () => {
      const { error } = await sb.auth.resetPasswordForEmail(email, {
        redirectTo: location.origin + location.pathname,
      });
      if (error) return mensaje(msg, traducirError(error));
      mensaje(msg, "Te enviamos un correo para cambiar la contraseña.", "ok");
    });
  });

  // --- Guardar nueva contraseña ---
  $("#form-clave").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const msg = $("#clave-mensaje");
    const clave = $("#nueva-clave").value;
    const error = problemaClave(clave, $("#nueva-clave2").value, "");
    if (error) return mensaje(msg, error);

    await conBotonOcupado(botonEnvio(ev), async () => {
      const { data, error } = await sb.auth.updateUser({ password: clave });
      if (error) return mensaje(msg, traducirError(error));
      estado.recuperando = false;
      history.replaceState(null, "", location.pathname); // limpia el enlace del correo
      manejarSesion({ user: data.user });
    });
  });

  // --- Nombre y apellidos ---
  $("#form-nombre").addEventListener("submit", guardarNombre);
  $("#btn-cancelar-nombre").addEventListener("click", () => { mostrarPantalla("pantalla-app"); cambiarTab("mas"); });
  $("#btn-cambiar-nombre").addEventListener("click", () => abrirPantallaNombre(true));

  // --- Crear hogar ---
  $("#form-hogar").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const msg = $("#hogar-mensaje");
    const nombre = $("#hogar-nombre").value.trim();
    if (!nombre) return mensaje(msg, "Escribe un nombre para el hogar.");

    await conBotonOcupado(botonEnvio(ev), async () => {
      const { error } = await sb.rpc("crear_hogar", { p_nombre: nombre });
      if (error) return mensaje(msg, traducirError(error));
      await cargarHogar();
    });
  });

  // --- Ya me agregaron a un hogar ---
  $("#btn-revisar-hogar").addEventListener("click", async (ev) => {
    await conBotonOcupado(ev.currentTarget, async () => {
      const ok = await cargarHogar();
      if (!ok) mensaje($("#hogar-mensaje"), "Todavía no te han agregado a ningún hogar.");
    });
  });

  // --- Cerrar sesión (hay más de un botón) ---
  $$(".btn-salir").forEach((b) => b.addEventListener("click", () => sb.auth.signOut()));

  // --- Pestañas ---
  $$(".nav-inferior button").forEach((b) => {
    b.addEventListener("click", () => cambiarTab(b.dataset.tab));
  });

  // --- Botón ⚙️ de la cabecera (Mi cuenta y personas) ---
  // (delegado: también sirve para los botones "Ver" de las alertas, que se crean después)
  document.addEventListener("click", (ev) => {
    const ir = ev.target.closest("[data-tab-ir]");
    if (ir) cambiarTab(ir.dataset.tabIr);
    if (ev.target.closest("[data-ir-reporte]")) {
      cambiarTab("graficos");
      irA($("#caja-reporte"));
    }
  });

  // --- Alertas: "Ver todas" y "Ver" (lleva a esa categoría en Metas) ---
  $("#alertas-pres").addEventListener("click", (ev) => {
    if (ev.target.closest("[data-mas-alertas]")) {
      estado.alertasAbiertas = !estado.alertasAbiertas;
      renderPresupuestos();
      return;
    }
    // Desplegar el detalle de una alerta
    const cab = ev.target.closest("[data-abrir-alerta]");
    if (cab) {
      const fila = cab.parentElement;
      const abierta = !fila.classList.contains("abierta");
      fila.classList.toggle("abierta", abierta);
      fila.querySelector(".alerta-detalle").hidden = !abierta;
      cab.setAttribute("aria-expanded", String(abierta));
      return;
    }
    const ver = ev.target.closest("[data-ver-pres]");
    if (!ver) return;
    cambiarTab("metas");
    const li = $(`#lista-pres [data-pres="${CSS.escape(ver.dataset.verPres)}"]`);
    if (li) {
      li.scrollIntoView({ behavior: "smooth", block: "center" });
      li.classList.remove("resaltado");
      void li.offsetWidth; // reinicia la animación
      li.classList.add("resaltado");
    }
  });

  // --- Campana: muestra todas las alertas (o lleva a Metas si no hay) ---
  $("#btn-avisos").addEventListener("click", () => {
    cambiarTab("resumen");
    if (!$("#alertas-pres").children.length) { cambiarTab("metas"); return; }
    estado.alertasAbiertas = true;
    renderPresupuestos();
    irA($("#alertas-pres"));
  });

  // --- Botones (?) de ayuda en las tarjetas ---
  $$("[data-ayuda]").forEach((b) => b.addEventListener("click", () => {
    const caja = document.getElementById(b.dataset.ayuda);
    caja.hidden = !caja.hidden;
    b.setAttribute("aria-expanded", String(!caja.hidden));
  }));

  // --- "Falta pagar S/ X ›" lleva a la lista de pagos del mes ---
  $$("[data-ir-pagos]").forEach((b) => b.addEventListener("click", () => {
    cambiarTab("calendario");
    irA($("#lista-pagos-mes"));
  }));

  // --- Filtro por persona (Resumen y Registro comparten la elección) ---
  $$("[data-filtro-persona]").forEach((s) => s.addEventListener("change", () => {
    estado.persona = s.value;
    $$("[data-filtro-persona]").forEach((otro) => { otro.value = estado.persona; });
    renderResumen();
    renderMovimientos();
  }));

  // --- Categorías y fuentes rápidas ---
  $("#form-mov").addEventListener("click", (ev) => {
    const cat = ev.target.closest("[data-chip-cat]");
    const fuente = ev.target.closest("[data-chip-fuente]");
    if (cat) {
      $("#mov-categoria").value = cat.dataset.chipCat;
      const usado = leerHistorial().cats[cat.dataset.chipCat];
      if (usado) { // repite cómo la usaste la última vez
      }
      marcarChips();
    }
    if (fuente) {
      $("#mov-fuente").value = fuente.dataset.chipFuente;
      marcarChips();
    }
  });
  $("#mov-categoria").addEventListener("input", marcarChips);
  $("#mov-fuente").addEventListener("input", marcarChips);

  // --- Presupuestos ---
  $("#btn-nuevo-pres").addEventListener("click", () => abrirFormPres());
  $("#btn-cancelar-pres").addEventListener("click", cerrarFormPres);
  $("#form-pres").addEventListener("submit", guardarPres);
  $("#lista-pres").addEventListener("click", async (ev) => {
    const editar = ev.target.closest("[data-editar-pres]");
    const eliminar = ev.target.closest("[data-eliminar-pres]");
    if (editar) {
      const p = estado.presupuestos.find((x) => x.categoria === editar.dataset.editarPres);
      if (p) abrirFormPres(p);
    }
    if (eliminar) {
      if (!(await confirmarAqui(eliminar, `¿Eliminar el presupuesto de «${eliminar.dataset.eliminarPres}»?`, "Sí, eliminar"))) return;
      await conBotonOcupado(eliminar, async () => {
        const { error } = await sb.from("presupuestos").delete()
          .eq("hogar_id", estado.hogar.id).eq("categoria", eliminar.dataset.eliminarPres);
        if (error) return alert(traducirError(error));
        await cargarPresupuestos();
      });
    }
  });

  // --- Metas de ahorro ---
  $("#btn-nueva-meta").addEventListener("click", () => abrirFormMeta());
  $("#btn-cancelar-meta").addEventListener("click", cerrarFormMeta);
  $("#form-meta").addEventListener("submit", guardarMeta);
  $("#lista-metas").addEventListener("click", async (ev) => {
    const aportar = ev.target.closest("[data-aportar]");
    const retirar = ev.target.closest("[data-retirar]");
    const editar = ev.target.closest("[data-editar-meta]");
    const eliminar = ev.target.closest("[data-eliminar-meta]");

    if (aportar || retirar) {
      const boton = aportar || retirar;
      const id = boton.dataset.aportar || boton.dataset.retirar;
      const input = $(`[data-monto-meta="${CSS.escape(id)}"]`);
      const monto = leerMonto(input.value);
      if (monto === null) { input.focus(); return alert("Escribe un monto mayor que 0 (máximo 2 decimales)."); }
      await conBotonOcupado(boton, async () => {
        const { error } = await sb.rpc("aportar_meta", { p_meta: id, p_monto: retirar ? -monto : monto });
        if (error) return alert(traducirError(error));
        await cargarMetas();
      });
    }
    if (editar) {
      const m = estado.metas.find((x) => x.id === editar.dataset.editarMeta);
      if (m) abrirFormMeta(m);
    }
    if (eliminar) {
      const m = estado.metas.find((x) => x.id === eliminar.dataset.eliminarMeta);
      if (!(await confirmarAqui(eliminar, `¿Eliminar la meta «${m ? m.nombre : ""}»? Se pierde lo anotado como ahorrado.`, "Sí, eliminar"))) return;
      await conBotonOcupado(eliminar, async () => {
        const { error } = await sb.from("metas").delete().eq("id", eliminar.dataset.eliminarMeta);
        if (error) return alert(traducirError(error));
        await cargarMetas();
      });
    }
  });

  // --- Reporte ---
  $$("[data-exportar]").forEach((b) => b.addEventListener("click", () => exportar(b.dataset.exportar, b)));

  // --- Cambiar mes: flechas, ventana de meses y "volver al mes actual" ---
  $$(".btn-mes").forEach((b) => b.addEventListener("click", () => {
    irAMes(new Date(estado.mes.getFullYear(), estado.mes.getMonth() + Number(b.dataset.mes), 1));
  }));
  $("#btn-elegir-mes").addEventListener("click", () => {
    if ($("#picker-mes").hidden) abrirPickerMes(); else cerrarPickerMes();
  });
  $$("[data-anio]").forEach((b) => b.addEventListener("click", () => {
    pickerAnio += Number(b.dataset.anio);
    renderPickerMes();
  }));
  $("#picker-meses").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-elegir-mes]");
    if (b) irAMes(new Date(pickerAnio, Number(b.dataset.elegirMes), 1));
  });
  $("#picker-hoy").addEventListener("click", () => irAMes(new Date()));
  $("#aviso-mes").addEventListener("click", (ev) => {
    if (ev.target.closest("[data-volver-hoy]")) irAMes(new Date());
  });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") cerrarPickerMes(); });

  // --- Calendario: tocar un día muestra su detalle ---
  $("#cal-dias").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-dia]");
    if (!b) return;
    estado.diaElegido = b.dataset.dia;
    renderCalendario();
    $("#cal-detalle").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  // --- Cambiar moneda que se resume ---
  $("#sel-moneda").addEventListener("change", (ev) => {
    estado.moneda = ev.target.value === "USD" ? "USD" : "PEN";
    localStorage.setItem("moneda", estado.moneda);
    renderResumen();
    renderDeudas();
    renderCalendario();
    if (!$("#tab-graficos").hidden) cargarGraficos();
  });

  // --- Movimientos ---
  $$("[data-ir-nuevo]").forEach((b) => b.addEventListener("click", () => abrirFormMov()));
  $$("#form-mov .selector-tipo button").forEach((b) => b.addEventListener("click", () => elegirTipo(b.dataset.tipo)));
  $("#form-mov").addEventListener("submit", guardarMov);
  $("#btn-cancelar-mov").addEventListener("click", cerrarFormMov);


  $$(".filtros button").forEach((b) => b.addEventListener("click", () => aplicarFiltro(b.dataset.filtro)));

  // Tocar "Fijos" o "Variables" en el Resumen abre la lista filtrada.
  $$("[data-ver-filtro]").forEach((b) => b.addEventListener("click", () => {
    aplicarFiltro(b.dataset.verFiltro);
    cambiarTab("movimientos");
  }));

  const clickMovimiento = async (ev) => {
    const editar = ev.target.closest("[data-editar]");
    const borrar = ev.target.closest("[data-borrar]");

    if (editar) {
      const mov = estado.movimientos.find((m) => m.id === editar.dataset.editar);
      if (mov) abrirFormMov(mov);
    }

    if (borrar) {
      if (!(await confirmarAqui(borrar, "¿Borrar este movimiento? No se puede deshacer.", "Sí, borrar"))) return;
      await conBotonOcupado(borrar, async () => {
        const { error } = await sb.from("movimientos").delete().eq("id", borrar.dataset.borrar);
        if (error) return alert(traducirError(error));
        await cargarDatosMes();
      });
    }
  };
  $("#lista-mov").addEventListener("click", clickMovimiento);
  $("#tabla-mov").addEventListener("click", clickMovimiento);
  $("#buscar-mov").addEventListener("input", (ev) => { estado.buscar = ev.target.value; renderMovimientos(); });
  $("#filtro-cat").addEventListener("change", (ev) => { estado.filtroCat = ev.target.value; renderMovimientos(); });
  // Si se agranda/achica la ventana, mostrar u ocultar el formulario fijo de Registro.
  window.matchMedia("(min-width: 1024px)").addEventListener("change", () => {
    if (!estado.hogar) return;
    if (esEscritorio()) { if (!$("#tab-movimientos").hidden) asegurarFormEscritorio(); }
    else if (!estado.editando) $("#form-mov").hidden = true;
  });
  $("#cal-detalle-movs").addEventListener("click", clickMovimiento);

  // --- Gastos fijos ---
  $("#btn-nuevo-fijo").addEventListener("click", () => abrirFormFijo());
  $("#btn-cancelar-fijo").addEventListener("click", cerrarFormFijo);
  $("#form-fijo").addEventListener("submit", guardarFijo);
  $$("#fijo-frecuencia button").forEach((b) => b.addEventListener("click", () => elegirFrecuencia(b.dataset.frecuencia)));
  $$("#fijo-tipo button").forEach((b) => b.addEventListener("click", () => elegirTipoFijo(b.dataset.tipoFijo)));

  $("#lista-fijos").addEventListener("click", async (ev) => {
    const editar = ev.target.closest("[data-editar-fijo]");
    const eliminar = ev.target.closest("[data-eliminar-fijo]");

    if (editar) {
      const fijo = estado.fijos.find((f) => f.id === editar.dataset.editarFijo);
      if (fijo) abrirFormFijo(fijo);
    }

    if (eliminar) {
      const fijo = estado.fijos.find((f) => f.id === eliminar.dataset.eliminarFijo);
      const nombre = fijo ? fijo.descripcion : "este gasto fijo";
      if (!(await confirmarAqui(eliminar, `¿Eliminar «${nombre}»? Ya no se repetirá desde este mes; los meses pagados se conservan.`, "Sí, eliminar"))) return;
      await conBotonOcupado(eliminar, async () => {
        const { error } = await sb.rpc("eliminar_fijo", {
          p_fijo: eliminar.dataset.eliminarFijo,
          p_mes_actual: aISO(primerDiaDelMes(new Date())),
        });
        if (error) return alert(traducirError(error));
        await Promise.all([cargarFijos(), cargarDatosMes()]);
      });
    }
  });

  // --- Deudas ---
  $("#btn-nueva-deuda").addEventListener("click", () => abrirFormDeuda());
  $("#btn-cancelar-deuda").addEventListener("click", cerrarFormDeuda);
  $("#form-deuda").addEventListener("submit", guardarDeuda);

  $("#lista-deudas").addEventListener("click", async (ev) => {
    const editar = ev.target.closest("[data-editar-deuda]");
    const eliminar = ev.target.closest("[data-eliminar-deuda]");

    if (editar) {
      const deuda = estado.deudas.find((d) => d.id === editar.dataset.editarDeuda);
      if (deuda) abrirFormDeuda(deuda);
    }

    if (eliminar) {
      const deuda = estado.deudas.find((d) => d.id === eliminar.dataset.eliminarDeuda);
      const nombre = deuda ? deuda.nombre : "esta deuda";
      if (!(await confirmarAqui(eliminar, `¿Eliminar «${nombre}»? Se quitan sus cuotas pendientes; las ya pagadas se conservan como gastos.`, "Sí, eliminar"))) return;
      await conBotonOcupado(eliminar, async () => {
        const { error } = await sb.rpc("eliminar_deuda", {
          p_deuda: eliminar.dataset.eliminarDeuda,
          p_mes_actual: aISO(primerDiaDelMes(new Date())),
        });
        if (error) return alert(traducirError(error));
        await Promise.all([cargarDeudas(), cargarDatosMes()]);
      });
    }
  });

  // --- Pagar / desmarcar un pago del mes ---
  const clickPago = async (ev) => {
    const pagar = ev.target.closest("[data-pagar]");
    const desmarcar = ev.target.closest("[data-desmarcar]");

    if (pagar) {
      const pago = estado.pagosMes.find((p) => p.id === pagar.dataset.pagar);
      if (!pago) return;
      // Fecha del gasto: hoy si el pago es de este mes; si no, su fecha de vencimiento.
      const hoy = new Date();
      const mismoMes = pago.fecha_venc.slice(0, 7) === aISO(hoy).slice(0, 7);
      await conBotonOcupado(pagar, async () => {
        const { error } = await sb.rpc("marcar_pagado", {
          p_pago: pago.id, p_fecha: mismoMes ? aISO(hoy) : pago.fecha_venc,
        });
        if (error) return alert(traducirError(error));
        await Promise.all([cargarDatosMes(), cargarDeudas()]);
      });
    }

    if (desmarcar) {
      if (!(await confirmarAqui(desmarcar, estado.pagosMes.find((x) => x.id === desmarcar.dataset.desmarcar)?.tipo === "ingreso"
        ? "¿Desmarcar este cobro? Se quitará el ingreso que se registró."
        : "¿Desmarcar este pago? Se quitará el gasto que se registró.", "Sí, desmarcar"))) return;
      await conBotonOcupado(desmarcar, async () => {
        const { error } = await sb.rpc("desmarcar_pagado", { p_pago: desmarcar.dataset.desmarcar });
        if (error) return alert(traducirError(error));
        await Promise.all([cargarDatosMes(), cargarDeudas()]);
      });
    }
  };
  $("#lista-pagos-mes").addEventListener("click", clickPago);
  // Recordar qué grupos de "Pagos del mes" están abiertos (al recargar la lista)
  $("#lista-pagos-mes").addEventListener("toggle", (ev) => {
    const g = ev.target.closest("[data-grupo]");
    if (g) estado.grupoAbierto[g.dataset.grupo] = g.open;
  }, true);
  $("#ir-fijos").addEventListener("click", () => irA($("#seccion-fijos")));
  $("#cal-detalle-pagos").addEventListener("click", clickPago);

  // --- Agregar persona al hogar (solo admin) ---
  $("#form-miembro").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const msg = $("#miembro-mensaje");
    const email = $("#miembro-email").value.trim();
    const rol = $("#miembro-rol").value;
    if (!emailValido(email)) return mensaje(msg, "Escribe un correo válido.");

    await conBotonOcupado(botonEnvio(ev), async () => {
      const { error } = await sb.rpc("agregar_miembro", {
        p_hogar: estado.hogar.id, p_email: email, p_rol: rol,
      });
      if (error) return mensaje(msg, traducirError(error));
      mensaje(msg, "Persona agregada. Ya puede entrar y tocar «Ya me agregaron».", "ok");
      $("#miembro-email").value = "";
      cargarMiembros();
    });
  });

  // --- Quitar persona (solo admin) ---
  $("#lista-miembros").addEventListener("click", async (ev) => {
    const boton = ev.target.closest("[data-quitar]");
    if (!boton) return;
    if (!(await confirmarAqui(boton, "¿Quitar a esta persona del hogar? Ya no podrá ver los datos.", "Sí, quitar"))) return;

    await conBotonOcupado(boton, async () => {
      const { error } = await sb.from("miembros").delete()
        .eq("hogar_id", estado.hogar.id)
        .eq("user_id", boton.dataset.quitar);
      if (error) return alert(traducirError(error));
      cargarMiembros();
    });
  });
}

iniciar();
