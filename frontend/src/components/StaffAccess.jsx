import { useEffect, useState } from "react";
import { authenticatedFetch } from "../lib/api";
import { getSupabase } from "../lib/supabase";
import { StaffContext } from "./staffContext";

export default function StaffAccess({ children }) {
  const [authState, setAuthState] = useState({
    session: undefined, staffId: null, status: "checking", version: 0,
  });
  const { session, staffId, status, version, verificationError } = authState;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      const { data: { subscription } } = getSupabase().auth.onAuthStateChange((event, nextSession) => {
        setAuthState(previous => {
          const userId = nextSession?.user?.id;
          const preserveAccess = (event === "TOKEN_REFRESHED" || event === "SIGNED_IN") && userId
            && previous.session?.user?.id === userId && previous.staffId === userId;
          return {
            session: nextSession,
            staffId: preserveAccess ? userId : null,
            status: "checking",
            version: previous.version + 1,
          };
        });
      });
      return () => subscription.unsubscribe();
    } catch (error) {
      setMessage(error.message);
      setAuthState(previous => ({
        session: null, staffId: null, status: "checking", version: previous.version + 1,
      }));
    }
  }, []);

  useEffect(() => {
    if (!session) return;
    let active = true;
    const userId = session.user?.id;
    const verification = userId
      ? authenticatedFetch("/api/auth/me")
      : Promise.reject(new Error("La sesión no contiene una identidad válida."));
    verification
      .then(response => {
        if (!response.ok) {
          throw new Error(response.status === 403
            ? "Tu cuenta no tiene acceso al equipo."
            : response.status === 401
              ? "La sesión ya no es válida. Cierra sesión e ingresa nuevamente."
              : "No se pudo verificar el acceso. Intenta nuevamente.");
        }
        if (active) {
          setAuthState(previous => previous.version === version
            ? { ...previous, staffId: userId, status: "allowed" }
            : previous);
        }
      })
      .catch(error => {
        if (active) {
          setAuthState(previous => previous.version === version
            ? { ...previous, staffId: null, status: "denied", verificationError: error.message }
            : previous);
        }
      });
    return () => { active = false; };
  }, [session, version]);

  async function signIn(event) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const { error } = await getSupabase().auth.signInWithPassword({ email, password });
      if (error) throw error;
      setPassword("");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setMessage("");
    try {
      const { error } = await getSupabase().auth.signOut({ scope: "local" });
      if (error) throw error;
    } catch (error) {
      setMessage(error.message);
    }
  }

  if (session?.user?.id && staffId === session.user.id) {
    return <StaffContext.Provider value={{ signOut, message }}>{children}</StaffContext.Provider>;
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-sm rounded-2xl border bg-white p-6">
        <h1 className="text-xl font-semibold">Acceso del equipo</h1>
        {session === undefined || (session && status !== "denied") ? (
          <p role="status" className="mt-4">Verificando sesión…</p>
        ) : session ? (
          <>
            <p role="alert" className="mt-4 text-rose-700">{message || verificationError}</p>
            <button type="button" className="mt-4 text-sky-800 underline" onClick={signOut}>Cerrar sesión</button>
          </>
        ) : (
          <form onSubmit={signIn} className="mt-4 space-y-4">
            <label className="block">Correo
              <input className="mt-1 w-full rounded border p-2" type="email" autoComplete="username" required value={email} onChange={event => setEmail(event.target.value)} />
            </label>
            <label className="block">Contraseña
              <input className="mt-1 w-full rounded border p-2" type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} />
            </label>
            {message && <p role="alert" className="text-rose-700">{message}</p>}
            <button className="rounded bg-sky-700 px-4 py-2 text-white disabled:opacity-50" disabled={busy}>
              {busy ? "Ingresando…" : "Ingresar"}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
