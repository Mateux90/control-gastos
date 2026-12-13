# Control de gastos — guía rápida

## Archivos
| Archivo | Para qué sirve |
|---|---|
| `index.html` | Las pantallas (login, hogar, app) |
| `styles.css` | El diseño (pensado para celular) |
| `app.js` | La lógica: login, hogar, miembros |
| `config.js` | URL y clave pública de Supabase |
| `supabase/esquema.sql` | Tablas y permisos de la base de datos |

## 1. Crear el proyecto en Supabase
1. Entra a https://supabase.com y crea una cuenta (gratis).
2. **New project** → ponle un nombre (ej. `control-gastos`), una contraseña de base de datos (guárdala) y la región más cercana (ej. *South America (São Paulo)*).
3. Espera 1–2 minutos a que termine de crearse.

## 2. Crear las tablas
1. Menú izquierdo → **SQL Editor** → **New query**.
2. Copia **todo** el contenido de `supabase/esquema.sql`, pégalo y toca **Run**.
3. Debe decir *Success. No rows returned*. En **Table Editor** verás las 7 tablas.
4. Repite lo mismo, en orden, con `supabase/02_gastos_fijos.sql` (gastos fijos que se repiten cada mes)
   `supabase/03_deudas.sql` (deudas e hipotecas con cuotas mensuales)
   `supabase/04_metas.sql` (metas de ahorro con aportes),
   `supabase/05_nombres.sql` (nombre y apellidos de cada persona)
   `supabase/06_fijos_semanales.sql` (gastos fijos semanales),
   `supabase/07_ingresos_fijos.sql` (ingresos fijos: sueldo, pensión…)
   y `supabase/08_asistente.sql` (límite diario del asistente Ahorrín).

## 3. Conectar la app
1. Menú izquierdo → **Project Settings** → **API Keys** (o **Data API**).
2. Copia la **Project URL** y la clave **anon / publishable**.
3. Pégalas en `config.js`.
   ⚠️ Nunca uses la clave **service_role / secret**: esa da acceso total.

## 4. Configurar el login
1. **Authentication** → **URL Configuration**:
   - **Site URL**: `http://127.0.0.1:5500` (mientras pruebas en tu PC).
   - **Redirect URLs**: agrega `http://127.0.0.1:5500/**`.
   - Cuando publiques en Vercel/Netlify, cambia la Site URL por la dirección real y agrégala también en Redirect URLs.
2. (Opcional) **Authentication** → **Sign In / Providers** → **Email**: si desactivas *Confirm email*, las cuentas se crean sin tener que confirmar por correo.

## 5. Probar en tu PC
1. En VS Code, clic derecho sobre `index.html` → **Open with Live Server**.
2. **Crear cuenta nueva** con tu correo → confirma desde el correo → **Entrar**.
3. Crea tu hogar: quedas como **Administrador**.
4. Para tu mamá: que ella cree su cuenta, y tú en **Más → Agregar persona** pones su correo con permiso **Editor**. Ella toca **Ya me agregaron**.

## 6. Publicada en internet (GitHub Pages)
- Dirección de la app: **https://mateux90.github.io/control-gastos/**
- Código: https://github.com/Mateux90/control-gastos
- En Supabase (**Authentication → URL Configuration**) la Site URL es la dirección de arriba,
  y en Redirect URLs están `https://mateux90.github.io/control-gastos/**` y `http://127.0.0.1:5500/**`.

### Cómo actualizar la app publicada
Después de cambiar algo, en la terminal de VS Code (dentro de esta carpeta):
```
git add -A
git commit -m "Describe el cambio"
git push
```
En 1–2 minutos GitHub Pages publica la nueva versión (recarga con Ctrl + F5).

## 7. Asistente Ahorrín (IA)
El chanchito responde preguntas sobre los gastos del hogar usando Claude (Anthropic).
La función vive en Supabase: `supabase/functions/asistente/index.ts` (ya está subida con el nombre **asistente**).

Para activarlo hace falta una clave de la API de Anthropic (cada pregunta cuesta centavos):
1. Entra a https://console.anthropic.com, crea tu cuenta, agrega saldo (Billing) y crea una clave en **API Keys**.
2. En Supabase: **Edge Functions → Secrets → Add new secret**
   - Name: `ANTHROPIC_API_KEY`
   - Value: tu clave (empieza con `sk-ant-…`). **No la pongas nunca en `config.js` ni en el código.**
3. Listo: toca el chanchito → «Preguntarme sobre tus gastos».

Cada persona puede hacer hasta 30 preguntas al día (se cambia en `LIMITE_DIARIO` dentro de la función).
El asistente solo responde: no registra ni borra nada. Para responder, la app le envía un resumen
de los datos del hogar del mes visto (montos, categorías, pagos, metas, deudas).

## Roles
- **Administrador**: todo (incluye borrar y agregar personas).
- **Editor**: ve, agrega y edita.
- **Solo lectura**: solo ve.

Los permisos los controla Supabase (RLS), no solo la pantalla: aunque alguien modifique la página, la base de datos no lo deja.
