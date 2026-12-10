import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, onUnauthorized, tokenStore } from './api.js';
import { connectRealtime, disconnectRealtime, subscribe } from './realtime.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const logout = useCallback(() => {
    tokenStore.clear();
    disconnectRealtime();
    setUser(null);
  }, []);

  useEffect(() => {
    onUnauthorized(logout);
    const off = subscribe('session:revoked', logout);
    const token = tokenStore.get();
    if (!token) { setLoading(false); return off; }
    api.get('/auth/me')
      .then((me) => { setUser(me); connectRealtime(token); })
      .catch(() => tokenStore.clear())
      .finally(() => setLoading(false));
    return off;
  }, [logout]);

  const login = useCallback(async (email, password) => {
    const { token, user: me } = await api.post('/auth/login', { email, password });
    tokenStore.set(token);
    connectRealtime(token);
    setUser(me);
    return me;
  }, []);

  // after the user edits their own profile
  const updateUser = useCallback((me) => setUser((u) => ({ ...u, ...me })), []);
  const value = useMemo(() => ({ user, loading, login, logout, updateUser, isAdmin: user?.role === 'admin' }), [user, loading, login, logout, updateUser]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
