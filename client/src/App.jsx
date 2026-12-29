import { useEffect, useRef, useState } from 'react';
import { createClient } from '@supabase/supabase-js';
import { motion, AnimatePresence } from 'framer-motion';
import { MessageCircle, Users, ShieldCheck, Zap, ArrowRight, Sparkles, Send, SkipForward, LogOut, Lock, Heart, X, Flag, Ban, FileText, Sun, Moon, Download, Phone, PhoneOff, Mic, MicOff } from 'lucide-react';

const API = import.meta.env.VITE_API_URL || '';
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
const supabase = SUPABASE_URL && SUPABASE_ANON_KEY ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const CHAT_THEMES = [
  { id: 'general', label: 'Général', desc: 'Discussion libre et aléatoire' },
  { id: 'manga', label: 'Manga / Anime', desc: 'Shonen, seinen, théories, scans' },
  { id: 'religion', label: 'Religion & Foi', desc: 'Échanges respectueux & spiritualité' },
  { id: 'confidence', label: 'Confidences', desc: 'Parler à cœur ouvert sans jugement' },
  { id: 'love', label: 'Amour & Relations', desc: 'Conseils, rencontres, vécu' },
  { id: 'tech', label: 'Tech & Gaming', desc: 'Code, jeux vidéo, IA, hardware' },
  { id: 'culture', label: 'Musique & Ciné', desc: 'Séries, rap, afrobeats, cinéma' },
  { id: 'business', label: 'Études & Business', desc: 'Projets, carrière, idées' }
];
const themeLabel = id => CHAT_THEMES.find(t => t.id === id)?.label || 'Général';

async function getSession(ageConfirmed = false) {
  let token = sessionStorage.getItem('jokkoo_token');
  let sessionId = sessionStorage.getItem('jokkoo_session_id');
  if (token && sessionId) return { token, sessionId };
  const response = await fetch(`${API}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ageConfirmed })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Impossible de créer une session.');
  sessionStorage.setItem('jokkoo_token', data.token);
  sessionStorage.setItem('jokkoo_session_id', data.sessionId);
  return { token: data.token, sessionId: data.sessionId };
}

function Header({ online, waiting, onAdmin, onLegal, theme, onToggleTheme }) {
  return (
    <header className="topbar">
      <a className="brand" href="#"><span className="brand-mark"><MessageCircle size={20}/></span>jokkoo<span className="brand-dot">.</span></a>
      <nav>
        <a href="#how">Comment ça marche</a>
        <a href="#safety">Sécurité</a>
        <button type="button" className="nav-link-btn" onClick={() => onLegal('privacy')}>Confidentialité</button>
        <button type="button" className="nav-link-btn" onClick={() => onLegal('terms')}>Conditions (18+)</button>
      </nav>
      <div className="top-actions">
        <span className="online-pill" title={`${online} en ligne, ${waiting} disponible(s)`}>
          <i/> {online} en ligne · {waiting} dispo
        </span>
        <button className="icon-btn" onClick={onToggleTheme} aria-label="Changer de thème" title="Mode clair / sombre">
          {theme === 'dark' ? <Sun size={16}/> : <Moon size={16}/>}
        </button>
        <button className="icon-btn admin-shortcut" onClick={onAdmin} aria-label="Administration"><Lock size={16}/></button>
      </div>
    </header>
  );
}

function LegalModal({ initialTab = 'privacy', onClose }) {
  const [tab, setTab] = useState(initialTab);
  return (
    <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <motion.div className="admin-modal legal-modal" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <button className="close-btn" onClick={onClose} aria-label="Fermer"><X/></button>
        <div className="eyebrow"><FileText size={13}/> INFORMATIONS LÉGALES</div>
        <div className="legal-tabs">
          <button type="button" className={tab === 'privacy' ? 'active' : ''} onClick={() => setTab('privacy')}>Politique de confidentialité</button>
          <button type="button" className={tab === 'terms' ? 'active' : ''} onClick={() => setTab('terms')}>Conditions d'utilisation (18+)</button>
        </div>
        <div className="legal-body">
          {tab === 'privacy' ? (
            <>
              <h3>1. Nature de l'anonymat sur Jokkoo</h3>
              <p>Jokkoo permet de discuter sans créer de compte ni fournir d'identité civile. Toutefois, <strong>aucun service en ligne ne peut garantir un anonymat absolu</strong> : des données techniques minimales (identifiant de session temporaire, horodatages, journaux serveur et adresse IP pour la limitation de débit et la sécurité) sont traitées.</p>
              <h3>2. Détection automatique des coordonnées</h3>
              <p>Dans les conversations gratuites, le serveur analyse les messages en temps réel afin de détecter et bloquer le partage direct de numéros de téléphone, d'adresses e-mail, de liens web et d'identifiants sociaux. Cette mesure protège les utilisateurs contre le spam et encadre le déblocage payant avec consentement mutuel.</p>
              <h3>3. Données enregistrées et conservation</h3>
              <p>Les sessions anonymes, métadonnées de conversation, messages, signalements et blocages sont enregistrés pour assurer le fonctionnement du service, la modération et la sécurité. Les données temporaires ont vocation à être purgées selon une durée de conservation limitée.</p>
              <h3>4. Partage de contacts</h3>
              <p>Lorsque l'échange de contacts payant est activé, aucune coordonnée n'est transmise sans confirmation serveur du paiement et accord explicite des deux interlocuteurs.</p>
            </>
          ) : (
            <>
              <h3>1. Accès réservé aux adultes (18 ans et plus)</h3>
              <p>L'utilisation de Jokkoo est strictement réservée aux personnes âgées d'au moins <strong>18 ans</strong>. En accédant au chat, tu confirmes être majeur(e) selon la loi de ton pays.</p>
              <h3>2. Règles de conduite</h3>
              <p>Sont strictement interdits : le harcèlement, les menaces, les propos haineux, la sollicitation commerciale, le spam, l'usurpation d'identité, ainsi que tout contenu illicite ou non consenti.</p>
              <h3>3. Signalement, blocage et sanctions</h3>
              <p>Chaque utilisateur peut quitter une conversation, passer à une autre personne, <strong>bloquer</strong> définitivement un interlocuteur pour sa session ou le <strong>signaler</strong> à l'administration. L'administration peut suspendre ou bannir toute session en cas d'abus.</p>
              <h3>4. Paiement à l'acte</h3>
              <p>Le tarif de la demande d'échange de contacts est affiché avant paiement. Le partage n'a lieu qu'après confirmation du paiement côté serveur et consentement mutuel des deux participants.</p>
            </>
          )}
        </div>
      </motion.div>
    </div>
  );
}

function AgeGateModal({ onConfirm, onCancel, onOpenLegal, busy, error }) {
  const [checked, setChecked] = useState(false);
  return (
    <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onCancel()}>
      <motion.div className="admin-modal age-modal" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <button className="close-btn" onClick={onCancel} aria-label="Fermer"><X/></button>
        <div className="eyebrow">ACCÈS RÉSERVÉ AUX ADULTES</div>
        <h2>Confirmation 18+</h2>
        <p className="muted">Jokkoo est un espace de discussion anonyme réservé aux personnes majeures. Les coordonnées sont filtrées dans le chat gratuit.</p>
        <label className="age-check">
          <input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />
          <span>
            Je confirme avoir <strong>18 ans ou plus</strong> et j'accepte les{' '}
            <button type="button" className="inline-link" onClick={() => onOpenLegal('terms')}>Conditions d'utilisation</button> et la{' '}
            <button type="button" className="inline-link" onClick={() => onOpenLegal('privacy')}>Politique de confidentialité</button>.
          </span>
        </label>
        {error && <p className="error-text">{error}</p>}
        <div className="age-actions">
          <button type="button" className="subtle-btn" onClick={onCancel}>Annuler</button>
          <button type="button" className="primary-btn" disabled={!checked || busy} onClick={onConfirm}>
            {busy ? 'Connexion…' : 'Accéder au chat'} <ArrowRight size={17}/>
          </button>
        </div>
      </motion.div>
    </div>
  );
}

function Admin({ onClose }) {
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [tab, setTab] = useState('overview');
  const [stats, setStats] = useState(null);
  const [reports, setReports] = useState([]);
  const [payments, setPayments] = useState([]);
  const [conversations, setConversations] = useState([]);
  const [priceHistory, setPriceHistory] = useState([]);
  const [price, setPrice] = useState(500);
  const [callPrice, setCallPrice] = useState(500);
  const [newPassword, setNewPassword] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function apiFetch(path, options = {}) {
    const r = await fetch(`${API}${path}`, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
        ...(options.headers || {})
      }
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 401) { setToken(''); sessionStorage.removeItem('jokkoo_admin'); }
      throw new Error(d.error || 'Erreur serveur');
    }
    return d;
  }

  async function login(e) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const r = await fetch(`${API}/api/admin/login`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({password}) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Connexion impossible');
      setToken(d.token); sessionStorage.setItem('jokkoo_admin', d.token); setPassword('');
    } catch(e) { setError(e.message); } finally { setBusy(false); }
  }

  async function loadAll() {
    if (!token) return;
    try {
      const [s, rep, pay, conv, hist] = await Promise.all([
        apiFetch('/api/admin/stats'),
        apiFetch('/api/admin/reports'),
        apiFetch('/api/admin/payments'),
        apiFetch('/api/admin/conversations'),
        apiFetch('/api/admin/pricing-history')
      ]);
      setStats(s); setPrice(s.price); setCallPrice(s.callPrice ?? 500);
      setReports(rep); setPayments(pay); setConversations(conv); setPriceHistory(hist);
    } catch (e) { setError(e.message); }
  }

  useEffect(() => { const t = sessionStorage.getItem('jokkoo_admin'); if (t) setToken(t); }, []);
  useEffect(() => {
    if (token) {
      loadAll();
      const i = setInterval(loadAll, 6000);
      return () => clearInterval(i);
    }
  }, [token]);

  async function savePrice(e) {
    e.preventDefault(); setError(''); setNotice('');
    try {
      const d = await apiFetch('/api/admin/pricing', { method: 'PUT', body: JSON.stringify({ price: Number(price), callPrice: Number(callPrice) }) });
      setStats(s => ({ ...s, price: d.price, callPrice: d.callPrice }));
      setNotice('Tarifs mis à jour.');
      loadAll();
    } catch (e) { setError(e.message); }
  }

  async function togglePayments() {
    setError(''); setNotice('');
    try {
      const d = await apiFetch('/api/admin/payments-toggle', { method: 'PUT', body: JSON.stringify({ enabled: !stats?.paymentsEnabled }) });
      setStats(s => ({ ...s, paymentsEnabled: d.paymentsEnabled }));
      setNotice(d.paymentsEnabled ? 'Paiements activés.' : 'Paiements désactivés.');
    } catch (e) { setError(e.message); }
  }

  async function handleReportAction(reportId, action) {
    setError(''); setNotice('');
    try {
      await apiFetch(`/api/admin/reports/${reportId}/action`, { method: 'POST', body: JSON.stringify({ action }) });
      setNotice(action === 'dismiss' ? 'Signalement ignoré.' : action === 'suspend' ? 'Session suspendue 24h.' : 'Session bannie.');
      loadAll();
    } catch (e) { setError(e.message); }
  }

  async function exportCsv() {
    setError('');
    try {
      const r = await fetch(`${API}/api/admin/payments/export.csv`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error('Export CSV impossible.');
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'jokkoo-transactions.csv'; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setError(e.message); }
  }

  async function changePassword(e) {
    e.preventDefault(); setError(''); setNotice('');
    try {
      const d = await apiFetch('/api/admin/password', { method: 'POST', body: JSON.stringify({ newPassword }) });
      setNewPassword(''); setNotice(d.message || 'Mot de passe mis à jour.');
    } catch (e) { setError(e.message); }
  }

  function logout() {
    sessionStorage.removeItem('jokkoo_admin'); setToken(''); setStats(null);
  }

  return (
    <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <motion.div className={`admin-modal ${token ? 'admin-dashboard' : ''}`} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <button className="close-btn" onClick={onClose} aria-label="Fermer"><X/></button>
        {!token ? (
          <>
            <div className="eyebrow">ESPACE PRIVÉ</div>
            <h2>Administration</h2>
            <p className="muted">Connecte-toi pour gérer Jokkoo.</p>
            <form onSubmit={login} className="admin-form">
              <input type="password" placeholder="Mot de passe administrateur" value={password} onChange={e => setPassword(e.target.value)} required/>
              <button className="primary-btn" disabled={busy}>Se connecter <ArrowRight size={17}/></button>
            </form>
            {error && <p className="error-text">{error}</p>}
          </>
        ) : (
          <>
            <div className="admin-head">
              <div>
                <div className="eyebrow">ADMINISTRATION JOKKOO</div>
                <h2>Tableau de bord</h2>
              </div>
              <button type="button" className="subtle-btn" onClick={logout}><LogOut size={14}/> Déconnexion</button>
            </div>
            <div className="legal-tabs">
              {[['overview','Vue d’ensemble'],['reports',`Signalements (${stats?.reports ?? 0})`],['conversations','Conversations'],['transactions','Transactions'],['security','Sécurité']].map(([id, label]) => (
                <button key={id} type="button" className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{label}</button>
              ))}
            </div>
            {error && <p className="error-text">{error}</p>}
            {notice && <p className="notice">{notice}</p>}
            <div className="admin-body">
              {tab === 'overview' && (
                <>
                  <div className="stats-grid">
                    {[
                      ['En ligne', stats?.online],
                      ['En attente', stats?.waiting],
                      ['En conversation', stats?.chatting],
                      ['Visiteurs (24h / 7j / 30j)', `${stats?.visitorsToday ?? 0} / ${stats?.visitorsWeek ?? 0} / ${stats?.visitorsMonth ?? 0}`],
                      ['Conversations (24h / total)', `${stats?.conversationsToday ?? 0} / ${stats?.conversations ?? 0}`],
                      ['Bans / Suspensions actifs', stats?.activeBans ?? 0],
                      ['Signalements ouverts', stats?.reports ?? 0],
                      ['Transactions', stats?.payments ?? 0],
                      ['Revenus confirmés', `${stats?.revenue ?? 0} F`]
                    ].map(([k, v]) => <div className="stat-card" key={k}><span>{k}</span><strong>{v ?? '—'}</strong></div>)}
                  </div>
                  <div className="admin-row">
                    <form className="price-form" onSubmit={savePrice}>
                      <label>Tarifs (FCFA) : Contacts / Appel 2+ min</label>
                      <div>
                        <input type="number" min="0" max="1000000" value={price} onChange={e => setPrice(e.target.value)} title="Tarif échange de contacts"/>
                        <input type="number" min="0" max="1000000" value={callPrice} onChange={e => setCallPrice(e.target.value)} title="Tarif prolongation appel"/>
                        <button className="primary-btn">Enregistrer</button>
                      </div>
                    </form>
                    <div className="toggle-box">
                      <label>Paiements à l'acte</label>
                      <button type="button" className={`subtle-btn ${stats?.paymentsEnabled ? 'active-pill' : ''}`} onClick={togglePayments}>
                        {stats?.paymentsEnabled ? 'Activés (cliquer pour désactiver)' : 'Désactivés (cliquer pour activer)'}
                      </button>
                    </div>
                  </div>
                  <div className="admin-section">
                    <h3>Historique des changements de prix</h3>
                    {priceHistory.length === 0 ? <p className="muted">Aucun changement enregistré.</p> : (
                      <div className="admin-list">
                        {priceHistory.map(h => (
                          <div className="admin-item" key={h.id}>
                            <span>{h.oldPrice ?? '—'} F → <strong>{h.newPrice} F</strong></span>
                            <small>{new Date(h.changedAt).toLocaleString('fr-FR')}</small>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
              {tab === 'reports' && (
                <div className="admin-list">
                  {reports.length === 0 ? <p className="muted">Aucun signalement.</p> : reports.map(r => (
                    <div className="admin-item report-row" key={r.id}>
                      <div>
                        <strong>{r.reason}</strong> <span className={`badge ${r.status}`}>{r.status}</span>
                        <small>Conv: {r.conversationId?.slice(0, 8)}… · {new Date(r.createdAt).toLocaleString('fr-FR')}</small>
                        {(r.reportedBanned || (r.reportedSuspendedUntil && new Date(r.reportedSuspendedUntil) > new Date())) && (
                          <small className="error-text">Session déjà sanctionnée</small>
                        )}
                      </div>
                      <div className="row-actions">
                        <button type="button" className="subtle-btn" onClick={() => handleReportAction(r.id, 'dismiss')}>Ignorer</button>
                        <button type="button" className="subtle-btn" onClick={() => handleReportAction(r.id, 'suspend')}>Suspendre 24h</button>
                        <button type="button" className="subtle-btn danger" onClick={() => handleReportAction(r.id, 'ban')}>Bannir</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {tab === 'conversations' && (
                <div className="admin-list">
                  {conversations.length === 0 ? <p className="muted">Aucune conversation.</p> : conversations.map(c => (
                    <div className="admin-item" key={c.id}>
                      <div>
                        <strong>{c.id.slice(0, 8)}…</strong> <span className="badge">{c.status}</span>
                        <small>{new Date(c.startedAt).toLocaleString('fr-FR')} · {c.messageCount} message(s)</small>
                      </div>
                      <small>{c.endedAt ? `Fin : ${new Date(c.endedAt).toLocaleTimeString('fr-FR')}` : 'En cours'}</small>
                    </div>
                  ))}
                </div>
              )}
              {tab === 'transactions' && (
                <>
                  <div className="admin-row">
                    <span className="muted">{payments.length} transaction(s) récente(s)</span>
                    <button type="button" className="subtle-btn" onClick={exportCsv}><Download size={14}/> Exporter CSV</button>
                  </div>
                  <div className="admin-list">
                    {payments.length === 0 ? <p className="muted">Aucune transaction pour le moment.</p> : payments.map(p => (
                      <div className="admin-item" key={p.id}>
                        <div>
                          <strong>{p.amount} {p.currency}</strong> · {p.provider || 'N/A'} <span className="badge">{p.status}</span>
                          <small>Réf: {p.providerReference || p.id.slice(0, 8)} · {new Date(p.createdAt).toLocaleString('fr-FR')}</small>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
              {tab === 'security' && (
                <form className="price-form" onSubmit={changePassword}>
                  <label>Changer le mot de passe administrateur (12 caractères min.)</label>
                  <div>
                    <input type="password" minLength={12} placeholder="Nouveau mot de passe" value={newPassword} onChange={e => setNewPassword(e.target.value)} required/>
                    <button className="primary-btn">Mettre à jour</button>
                  </div>
                </form>
              )}
            </div>
          </>
        )}
      </motion.div>
    </div>
  );
}

function Chat({ session, onClose, online, waiting, waitingByTheme = {} }) {
  const [status,setStatus]=useState('idle');
  const [selectedTheme,setSelectedTheme]=useState('general');
  const [activeTheme,setActiveTheme]=useState('general');
  const [roomId,setRoomId]=useState(null);
  const [messages,setMessages]=useState([]);
  const [text,setText]=useState('');
  const [typing,setTyping]=useState(false);
  const [notice,setNotice]=useState('');
  const [report,setReport]=useState(false);
  const [blockConfirm,setBlockConfirm]=useState(false);
  const [contactModal,setContactModal]=useState(false);
  const [payConfig,setPayConfig]=useState(null);
  const [creditBalance,setCreditBalance]=useState(0);
  const [shareRequest,setShareRequest]=useState(null);
  const [contactInput,setContactInput]=useState('');
  const [payBusy,setPayBusy]=useState(false);
  const [payError,setPayError]=useState('');
  const [callState,setCallState]=useState('idle'); // idle | calling | incoming | active | paused_payment
  const [callId,setCallId]=useState(null);
  const [callExtended,setCallExtended]=useState(false);
  const [callSecondsLeft,setCallSecondsLeft]=useState(120);
  const [callMuted,setCallMuted]=useState(false);
  const [callPayModal,setCallPayModal]=useState(false);
  const [callError,setCallError]=useState('');
  const messagesRef=useRef(null);
  const roomChannelRef=useRef(null);
  const lastTypingSentRef=useRef(0);
  const typingTimerRef=useRef(null);
  const pcRef=useRef(null);
  const localStreamRef=useRef(null);
  const remoteAudioRef=useRef(null);
  const freeUntilRef=useRef(null);
  const isCallerRef=useRef(false);

  function cleanupWebRTC() {
    if (pcRef.current) {
      try { pcRef.current.close(); } catch {}
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(t => t.stop());
      localStreamRef.current = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
    freeUntilRef.current = null;
    isCallerRef.current = false;
    setCallMuted(false);
  }

  async function setupPeerConnection(isInitiator) {
    cleanupWebRTC();
    isCallerRef.current = isInitiator;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    localStreamRef.current = stream;
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    pcRef.current = pc;
    stream.getTracks().forEach(track => pc.addTrack(track, stream));
    pc.ontrack = event => {
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = event.streams[0];
      }
    };
    pc.onicecandidate = event => {
      if (event.candidate && roomChannelRef.current) {
        roomChannelRef.current.send({
          type: 'broadcast',
          event: 'webrtc:ice',
          payload: { sender: session.sessionId, candidate: event.candidate }
        });
      }
    };
    if (isInitiator && roomChannelRef.current) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      roomChannelRef.current.send({
        type: 'broadcast',
        event: 'webrtc:offer',
        payload: { sender: session.sessionId, sdp: offer }
      });
    }
  }

  async function authFetch(path, options = {}) {
    const r = await fetch(`${API}${path}`, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${session.token}`,
        ...(options.headers || {})
      }
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 401) {
        sessionStorage.removeItem('jokkoo_token');
        sessionStorage.removeItem('jokkoo_session_id');
      }
      const err = new Error(d.error || 'Erreur serveur.');
      err.blocked = d.blocked;
      throw err;
    }
    return d;
  }

  // Canal personnel Supabase Realtime (match:found, chat:ended, contacts:update, session:banned)
  useEffect(() => {
    if (!supabase || !session?.sessionId) return;
    const userCh = supabase.channel(`jokkoo:user:${session.sessionId}`);
    userCh
      .on('broadcast', { event: 'match:found' }, ({ payload }) => {
        setRoomId(payload.roomId);
        setActiveTheme(payload.theme || selectedTheme);
        setStatus('chatting');
        setMessages([]);
        setShareRequest(null);
        setContactInput('');
        setNotice('Une personne a été trouvée. Bonne conversation !');
      })
      .on('broadcast', { event: 'chat:ended' }, ({ payload }) => {
        setRoomId(null);
        setBlockConfirm(false);
        setContactModal(false);
        setShareRequest(null);
        setTyping(false);
        const r = payload?.reason;
        if (r === 'blocked') {
          setStatus('idle');
          setMessages([]);
          setNotice('Interlocuteur bloqué. Vous ne serez plus mis en relation.');
        } else {
          setStatus('ended');
          if (r === 'left' || r === 'next' || r === 'disconnected') {
            setNotice('Ton interlocuteur a quitté la conversation.');
          } else {
            setNotice('Conversation terminée.');
          }
        }
      })
      .on('broadcast', { event: 'contacts:update' }, ({ payload }) => {
        setShareRequest(payload);
        setContactModal(true);
        if (payload.status === 'declined') setNotice('Échange de contacts refusé. Un éventuel paiement confirmé est crédité sur la session du demandeur.');
        if (payload.status === 'accepted') setNotice('Consentement mutuel validé : les coordonnées ont été partagées.');
      })
      .on('broadcast', { event: 'session:banned' }, () => {
        cleanupWebRTC();
        setCallState('idle');
        setCallId(null);
        setStatus('idle');
        setRoomId(null);
        setNotice('Ta session a été suspendue par la modération.');
      })
      .on('broadcast', { event: 'call:incoming' }, ({ payload }) => {
        setCallId(payload.callId);
        setCallExtended(false);
        setCallSecondsLeft(120);
        setCallError('');
        setCallState('incoming');
      })
      .on('broadcast', { event: 'call:started' }, async ({ payload }) => {
        setCallId(payload.callId);
        setCallExtended(Boolean(payload.extended));
        freeUntilRef.current = new Date(payload.freeUntil).getTime();
        setCallSecondsLeft(Math.max(0, Math.ceil((freeUntilRef.current - Date.now()) / 1000)));
        setCallState('active');
        if (isCallerRef.current) {
          try { await setupPeerConnection(true); } catch { setCallError('Micro refusé ou indisponible.'); }
        }
      })
      .on('broadcast', { event: 'call:extended' }, () => {
        setCallExtended(true);
        setCallPayModal(false);
        setCallState('active');
        if (localStreamRef.current) {
          localStreamRef.current.getAudioTracks().forEach(t => { t.enabled = !callMuted; });
        }
        if (remoteAudioRef.current) remoteAudioRef.current.muted = false;
        setNotice('Appel prolongé avec succès ! Vous pouvez continuer à parler.');
      })
      .on('broadcast', { event: 'call:ended' }, () => {
        cleanupWebRTC();
        setCallState('idle');
        setCallId(null);
        setCallPayModal(false);
      })
      .subscribe();
    return () => { supabase.removeChannel(userCh); };
  }, [session?.sessionId]);

  // Canal de salle Supabase Realtime (messages + typing)
  useEffect(() => {
    if (!supabase || !roomId || status !== 'chatting') return;
    const roomCh = supabase.channel(`jokkoo:room:${roomId}`);
    roomChannelRef.current = roomCh;
    roomCh
      .on('broadcast', { event: 'chat:message' }, ({ payload }) => {
        setMessages(v => v.some(m => m.id === payload.id) ? v : [...v, payload]);
      })
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        if (payload?.sender !== session.sessionId) {
          setTyping(true);
          clearTimeout(typingTimerRef.current);
          typingTimerRef.current = setTimeout(() => setTyping(false), 1800);
        }
      })
      .on('broadcast', { event: 'webrtc:offer' }, async ({ payload }) => {
        if (payload?.sender === session.sessionId) return;
        try {
          if (!pcRef.current) await setupPeerConnection(false);
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          const answer = await pcRef.current.createAnswer();
          await pcRef.current.setLocalDescription(answer);
          roomCh.send({ type: 'broadcast', event: 'webrtc:answer', payload: { sender: session.sessionId, sdp: answer } });
        } catch (e) { console.error('webrtc offer:', e); }
      })
      .on('broadcast', { event: 'webrtc:answer' }, async ({ payload }) => {
        if (payload?.sender === session.sessionId || !pcRef.current) return;
        try {
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(payload.sdp));
        } catch (e) { console.error('webrtc answer:', e); }
      })
      .on('broadcast', { event: 'webrtc:ice' }, async ({ payload }) => {
        if (payload?.sender === session.sessionId || !pcRef.current || !payload.candidate) return;
        try {
          await pcRef.current.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } catch {}
      })
      .subscribe();
    return () => {
      roomChannelRef.current = null;
      supabase.removeChannel(roomCh);
    };
  }, [roomId, status, session.sessionId]);

  // Synchronisation / filet de sécurité quand en attente ou en conversation
  useEffect(() => {
    if (status !== 'waiting' && status !== 'chatting') return;
    const interval = setInterval(async () => {
      try {
        const d = await authFetch('/api/match/status');
        if (d.status === 'chatting' && status === 'waiting') {
          setRoomId(d.roomId);
          setActiveTheme(d.theme || selectedTheme);
          setStatus('chatting');
          setMessages(d.messages || []);
          setNotice('Une personne a été trouvée. Bonne conversation !');
        } else if (d.status === 'chatting' && d.messages) {
          setMessages(prev => {
            const ids = new Set(prev.map(m => m.id));
            const added = d.messages.filter(m => !ids.has(m.id));
            return added.length ? [...prev, ...added] : prev;
          });
        } else if (d.status === 'idle' && status === 'chatting') {
          setStatus('ended');
          setRoomId(null);
          setTyping(false);
          setNotice('Ton interlocuteur a quitté la conversation.');
        }
      } catch { /* ignore transient poll errors */ }
    }, status === 'waiting' ? 2500 : 5000);
    return () => clearInterval(interval);
  }, [status]);

  useEffect(() => {
    if (status !== 'waiting' && status !== 'chatting') return;
    const onPageHide = () => {
      fetch(`${API}/api/chat/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
        keepalive: true
      }).catch(() => {});
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [status, session.token]);

  useEffect(() => {
    if (callState !== 'active' || callExtended) return;
    const t = setInterval(() => {
      if (!freeUntilRef.current) return;
      const left = Math.max(0, Math.ceil((freeUntilRef.current - Date.now()) / 1000));
      setCallSecondsLeft(left);
      if (left <= 0) {
        if (localStreamRef.current) {
          localStreamRef.current.getAudioTracks().forEach(tr => { tr.enabled = false; });
        }
        if (remoteAudioRef.current) remoteAudioRef.current.muted = true;
        setCallState('paused_payment');
        openCallPayModal();
      }
    }, 500);
    return () => clearInterval(t);
  }, [callState, callExtended]);

  useEffect(() => () => cleanupWebRTC(), []);

  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, typing]);

  async function start(overrideTheme){
    const chosen = typeof overrideTheme === 'string' ? overrideTheme : selectedTheme;
    setNotice(''); setRoomId(null); setMessages([]); setShareRequest(null); setActiveTheme(chosen); setStatus('waiting');
    try{
      const d = await authFetch('/api/match/find', { method: 'POST', body: JSON.stringify({ theme: chosen }) });
      if (d.status === 'chatting') {
        setRoomId(d.roomId); setActiveTheme(d.theme || chosen); setMessages([]); setStatus('chatting');
        setNotice('Une personne a été trouvée. Bonne conversation !');
      } else {
        setNotice(`Recherche d’une personne disponible (${themeLabel(chosen)})…`);
      }
    }catch(e){ setStatus('idle'); setNotice(e.message); }
  }
  async function send(e){
    e.preventDefault();
    if(!text.trim()||status!=='chatting')return;
    const draft = text;
    setText('');
    try{
      const d = await authFetch('/api/chat/message', { method: 'POST', body: JSON.stringify({ text: draft }) });
      if (d.message) setMessages(v => v.some(m => m.id === d.message.id) ? v : [...v, d.message]);
    }catch(err){
      if (!err.blocked) setText(draft);
      setNotice(err.message);
    }
  }
  function notifyTyping() {
    const now = Date.now();
    if (roomChannelRef.current && now - lastTypingSentRef.current > 1000) {
      lastTypingSentRef.current = now;
      roomChannelRef.current.send({ type: 'broadcast', event: 'typing', payload: { sender: session.sessionId } });
    }
  }
  async function next(){
    setStatus('waiting'); setRoomId(null); setMessages([]); setNotice(`Recherche d’une nouvelle personne (${themeLabel(selectedTheme)})…`);
    try{
      const d = await authFetch('/api/chat/next', { method: 'POST', body: JSON.stringify({ theme: selectedTheme }) });
      if (d.status === 'chatting') {
        setRoomId(d.roomId); setActiveTheme(d.theme || selectedTheme); setStatus('chatting');
        setNotice('Une personne a été trouvée. Bonne conversation !');
      }
    }catch(e){ setStatus('idle'); setNotice(e.message); }
  }
  async function leave(){
    setStatus('idle'); setRoomId(null); setMessages([]); setNotice('Tu as quitté la conversation.');
    try{ await authFetch('/api/chat/leave', { method: 'POST' }); }catch{}
  }
  async function blockPartner(){
    setBlockConfirm(false);
    try{
      await authFetch('/api/chat/block', { method: 'POST' });
      setStatus('idle'); setRoomId(null); setMessages([]);
      setNotice('Interlocuteur bloqué. Vous ne serez plus mis en relation.');
    }catch(e){ setNotice(e.message); }
  }
  async function sendReport(reason){
    setReport(false);
    try{
      await authFetch('/api/chat/report', { method: 'POST', body: JSON.stringify({ reason }) });
      setNotice('Merci. Ton signalement a été envoyé.');
    }catch(e){ setNotice(e.message); }
  }
  async function openContactExchange(){
    setPayError('');
    setContactModal(true);
    try{
      const [cfgRes, credRes] = await Promise.all([
        fetch(`${API}/api/payments/config`),
        fetch(`${API}/api/session/credit`, { headers: { Authorization: `Bearer ${session.token}` } })
      ]);
      if (cfgRes.ok) setPayConfig(await cfgRes.json());
      if (credRes.ok) { const c = await credRes.json(); setCreditBalance(c.balance || 0); }
    }catch{ setPayError('Impossible de charger la configuration de paiement.'); }
  }
  async function initiateContactShare(provider=''){
    setPayBusy(true); setPayError('');
    try{
      const d = await authFetch('/api/contacts/request', {
        method:'POST',
        body: JSON.stringify({ provider })
      });
      if (d.shareRequest) setShareRequest(d.shareRequest);
      if (d.checkoutUrl) window.open(d.checkoutUrl, '_blank', 'noopener,noreferrer');
    }catch(e){ setPayError(e.message); }finally{ setPayBusy(false); }
  }
  async function respondContactShare(accept){
    if (!shareRequest) return;
    setPayError('');
    try{
      const d = await authFetch('/api/contacts/respond', {
        method:'POST',
        body: JSON.stringify({ shareRequestId: shareRequest.id, accept, contact: contactInput.trim() })
      });
      if (d.shareRequest) setShareRequest(d.shareRequest);
    }catch(e){ setPayError(e.message); }
  }
  async function startCall(){
    setCallError('');
    try{
      isCallerRef.current = true;
      const d = await authFetch('/api/call/request', { method: 'POST' });
      setCallId(d.call?.id || null);
      setCallState('calling');
    }catch(e){ isCallerRef.current = false; setCallError(e.message); setNotice(e.message); }
  }
  async function acceptCall(){
    if (!callId) return;
    setCallError('');
    try{
      await setupPeerConnection(false);
      const d = await authFetch('/api/call/accept', { method: 'POST', body: JSON.stringify({ callId }) });
      if (d.call?.free_until) {
        freeUntilRef.current = new Date(d.call.free_until).getTime();
        setCallSecondsLeft(Math.max(0, Math.ceil((freeUntilRef.current - Date.now()) / 1000)));
      }
      setCallState('active');
    }catch(e){
      cleanupWebRTC();
      setCallError(e.message || 'Impossible d’accéder au micro.');
      await endCall();
    }
  }
  async function endCall(){
    cleanupWebRTC();
    setCallState('idle');
    setCallPayModal(false);
    try{ await authFetch('/api/call/end', { method: 'POST', body: JSON.stringify({ callId }) }); }catch{}
    setCallId(null);
  }
  function toggleMute(){
    const next = !callMuted;
    setCallMuted(next);
    if (localStreamRef.current && callState === 'active') {
      localStreamRef.current.getAudioTracks().forEach(t => { t.enabled = !next; });
    }
  }
  async function openCallPayModal(){
    setCallError('');
    setCallPayModal(true);
    try{
      const [cfgRes, credRes] = await Promise.all([
        fetch(`${API}/api/payments/config`),
        fetch(`${API}/api/session/credit`, { headers: { Authorization: `Bearer ${session.token}` } })
      ]);
      if (cfgRes.ok) setPayConfig(await cfgRes.json());
      if (credRes.ok) { const c = await credRes.json(); setCreditBalance(c.balance || 0); }
    }catch{ setCallError('Impossible de charger les tarifs.'); }
  }
  async function extendCall(provider=''){
    if (!callId) return;
    setPayBusy(true); setCallError('');
    try{
      const d = await authFetch('/api/call/extend', { method: 'POST', body: JSON.stringify({ callId, provider }) });
      if (d.extended) {
        setCallExtended(true);
        setCallPayModal(false);
        setCallState('active');
        if (localStreamRef.current) localStreamRef.current.getAudioTracks().forEach(t => { t.enabled = !callMuted; });
        if (remoteAudioRef.current) remoteAudioRef.current.muted = false;
      }
      if (d.checkoutUrl) window.open(d.checkoutUrl, '_blank', 'noopener,noreferrer');
    }catch(e){ setCallError(e.message); }finally{ setPayBusy(false); }
  }
  const formatTimer = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  return <div className="chat-screen"><div className="chat-top"><div><div className="eyebrow">ESPACE DE DISCUSSION</div><h2>Chat anonyme</h2></div><button className="icon-btn" onClick={()=>{leave();onClose();}}><X/></button></div><div className="chat-layout"><aside className="chat-sidebar"><div className="avatar-orb"><Sparkles/></div><h3>{status==='chatting'?'Anonyme':status==='ended'?'Conversation terminée':'Prêt à rencontrer ?'}</h3><p>{status==='chatting'?'Tu discutes en privé avec une personne.':status==='ended'?'Ton interlocuteur a quitté la discussion.':'Lance une recherche pour trouver quelqu’un.'}</p><div className="chat-status"><i className={status==='chatting'?'green':''}/>{status==='chatting'?'En conversation':status==='waiting'?'Recherche en cours':status==='ended'?'Interlocuteur parti':'Hors conversation'}</div><div className="sidebar-divider"/><div className="mini-stat"><Users size={16}/><span>{online} en ligne · {waiting} disponible(s)</span></div><div className="mini-stat"><Sparkles size={16}/><span>Thème : {themeLabel(status==='chatting'||status==='ended'?activeTheme:selectedTheme)}</span></div><div className="mini-stat"><ShieldCheck size={16}/><span>Discussion privée (18+)</span></div><div className="sidebar-tip">Ne partage jamais d'informations sensibles avec une personne que tu ne connais pas.</div></aside><section className="chat-main"><div className="chat-room-head"><div className="partner"><span className="partner-avatar"><Users size={18}/></span><div><strong>{status==='chatting'?'Utilisateur anonyme':'Jokkoo Chat'}</strong><small>{status==='chatting'?`Connecté · ${themeLabel(activeTheme)}`:status==='ended'?'Interlocuteur parti':`Thème : ${themeLabel(selectedTheme)}`}</small></div></div><div className="chat-actions"><button className="subtle-btn" onClick={startCall} disabled={status!=='chatting'||callState!=='idle'} title="Appel vocal (2 min gratuites)"><Phone size={15}/> <span>Appel 2 min</span></button><button className="subtle-btn" onClick={()=>setReport(true)} disabled={status!=='chatting'} title="Signaler"><Flag size={15}/> <span>Signaler</span></button><button className="subtle-btn danger" onClick={()=>setBlockConfirm(true)} disabled={status!=='chatting'} title="Bloquer"><Ban size={15}/> <span>Bloquer</span></button><button className="subtle-btn" onClick={()=>{endCall();next();}} disabled={status==='idle'} title="Suivant"><SkipForward size={15}/> <span>Suivant</span></button><button className="subtle-btn danger" onClick={()=>{endCall();leave();}} disabled={status==='idle'||status==='ended'} title="Quitter"><LogOut size={15}/></button></div></div><audio ref={remoteAudioRef} autoPlay playsInline />{callState!=='idle'&&<div className="call-bar">{callState==='calling'&&<><span>Appel en cours de sonnerie…</span><button type="button" className="subtle-btn danger" onClick={endCall}><PhoneOff size={14}/> Annuler</button></>}{callState==='incoming'&&<><span>Appel vocal entrant (2 min gratuites)</span><div className="row-actions"><button type="button" className="subtle-btn danger" onClick={endCall}>Refuser</button><button type="button" className="primary-btn" onClick={acceptCall}><Phone size={14}/> Accepter</button></div></>}{callState==='active'&&<><span><i className="live-pulse"/> Appel en direct · <strong>{callExtended ? 'Illimité (Prolongé)' : formatTimer(callSecondsLeft)}</strong></span><div className="row-actions"><button type="button" className="subtle-btn" onClick={toggleMute}>{callMuted ? <MicOff size={14}/> : <Mic size={14}/>} {callMuted ? 'Muet' : 'Micro'}</button>{!callExtended&&<button type="button" className="subtle-btn" onClick={openCallPayModal}>Prolonger</button>}<button type="button" className="subtle-btn danger" onClick={endCall}><PhoneOff size={14}/> Raccrocher</button></div></>}{callState==='paused_payment'&&<><span>2 min écoulées — Paiement requis pour continuer</span><div className="row-actions"><button type="button" className="primary-btn" onClick={openCallPayModal}>Continuer l’appel</button><button type="button" className="subtle-btn danger" onClick={endCall}><PhoneOff size={14}/> Raccrocher</button></div></>}</div>}<div className="messages-area" ref={messagesRef}>{status==='idle'&&<div className="empty-chat theme-picker-wrap"><div className="empty-icon"><MessageCircle size={30}/></div><h3>Choisis ton thème de discussion</h3><p>Tu seras mis en relation avec une personne qui a choisi le même thème.</p><div className="theme-grid">{CHAT_THEMES.map(t=><button type="button" key={t.id} className={`theme-chip ${selectedTheme===t.id?'active':''}`} onClick={()=>setSelectedTheme(t.id)}><div><strong>{t.label}</strong>{(waitingByTheme[t.id]||0)>0&&<span className="theme-count">{waitingByTheme[t.id]} en attente</span>}</div><small>{t.desc}</small></button>)}</div><button className="primary-btn" onClick={()=>start(selectedTheme)}>Trouver quelqu'un ({themeLabel(selectedTheme)}) <ArrowRight size={17}/></button></div>}{status==='waiting'&&<div className="empty-chat"><div className="loader-orbit"><span/></div><h3>Recherche en cours…</h3><p>Thème sélectionné : <strong>{themeLabel(selectedTheme)}</strong>. Nous cherchons une personne disponible.</p><button className="subtle-btn" onClick={leave}>Annuler la recherche</button></div>}{(status==='chatting'||status==='ended')&&<><div className="system-message">Vous êtes connectés anonymement · Thème : <strong>{themeLabel(activeTheme)}</strong>. Soyez respectueux.</div>{messages.map(m=><div className={`message ${m.sender===session.sessionId?'mine':'theirs'}`} key={m.id}><div>{m.text}</div><time>{new Date(m.sentAt).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}</time></div>)}{typing&&status==='chatting'&&<div className="typing">L'interlocuteur écrit…</div>}</>}{notice&&status!=='waiting'&&<div className="notice ended-notice"><span>{notice}</span>{status==='ended'&&<div className="row-actions"><button type="button" className="subtle-btn" onClick={()=>{setStatus('idle');setMessages([]);setNotice('');}}>Changer de thème</button><button type="button" className="primary-btn" onClick={()=>start(selectedTheme)}>Trouver quelqu’un d’autre <ArrowRight size={15}/></button></div>}</div>}</div><div className="chat-bottom"><button className="contact-btn" onClick={openContactExchange} disabled={status!=='chatting'}><Heart size={16}/> {shareRequest?.status==='pending_consent'?'Demande de contacts en cours…':'Échanger nos contacts'}</button><form className="message-form" onSubmit={send}><input value={text} onChange={e=>{setText(e.target.value);notifyTyping();}} placeholder={status==='chatting'?'Écris ton message…':'Lance une conversation pour écrire'} disabled={status!=='chatting'} maxLength={1000}/><button className="send-btn" disabled={status!=='chatting'||!text.trim()}><Send size={18}/></button></form><p className="chat-disclaimer"><Lock size={11}/> Ne partage pas de coordonnées dans le chat gratuit.</p></div></section></div>{report&&<div className="report-overlay"><div className="report-card"><h3>Signaler cette personne</h3><p className="muted">Un signalement sera transmis à l'administration.</p><div className="report-options">{['Comportement inapproprié','Harcèlement','Spam ou arnaque','Autre'].map(v=><button key={v} onClick={()=>sendReport(v)}>{v}</button>)}</div><button className="subtle-btn" onClick={()=>setReport(false)}>Annuler</button></div></div>}{blockConfirm&&<div className="report-overlay"><div className="report-card"><h3>Bloquer cet interlocuteur ?</h3><p className="muted">La conversation va se terminer immédiatement et vous ne serez plus mis en relation pendant ta session.</p><div className="age-actions"><button className="subtle-btn" onClick={()=>setBlockConfirm(false)}>Annuler</button><button className="primary-btn" onClick={blockPartner}>Confirmer le blocage</button></div></div></div>}{contactModal&&<div className="report-overlay" onMouseDown={e=>e.target===e.currentTarget&&setContactModal(false)}><div className="report-card contact-modal"><button className="close-btn" onClick={()=>setContactModal(false)} aria-label="Fermer"><X size={16}/></button><div className="eyebrow">ÉCHANGE SÉCURISÉ</div><h3>Échanger nos contacts</h3>{payError&&<p className="error-text">{payError}</p>}{!shareRequest ? (<>{payConfig ? (<><p className="muted">Tarif actuel : <strong>{payConfig.price} {payConfig.currency}</strong>{creditBalance>0 ? ` · Ton crédit : ${creditBalance} ${payConfig.currency}` : ''}.</p><p className="muted">Le partage n'a lieu qu'après confirmation du paiement côté serveur et consentement des deux personnes. En cas de refus, le montant payé est crédité sur ta session.</p>{!payConfig.paymentsEnabled ? (<div className="notice">Les paiements sont actuellement désactivés par l'administrateur.</div>) : (payConfig.price===0 || creditBalance>=payConfig.price) ? (<button className="primary-btn" disabled={payBusy} onClick={()=>initiateContactShare('')}>{payBusy?'Envoi…':creditBalance>=payConfig.price && payConfig.price>0 ? `Utiliser mon crédit (${payConfig.price} F)` : 'Envoyer la demande (0 F)'}</button>) : (<div className="provider-grid">{payConfig.providers?.wave ? <button className="primary-btn" disabled={payBusy} onClick={()=>initiateContactShare('wave')}>Payer avec Wave ({payConfig.price} F)</button> : <div className="notice">Wave : non configuré (clés API manquantes côté serveur).</div>}{payConfig.providers?.orange_money ? <button className="primary-btn" disabled={payBusy} onClick={()=>initiateContactShare('orange_money')}>Payer avec Orange Money ({payConfig.price} F)</button> : <div className="notice">Orange Money : non configuré (clés API manquantes côté serveur).</div>}</div>)}</>) : <p className="muted">Chargement…</p>}</>) : (<div className="share-status-box"><p className="muted">Statut : <strong>{shareRequest.status}</strong> ({shareRequest.appliedPrice} {shareRequest.currency})</p>{shareRequest.status==='awaiting_payment' && <div className="notice">En attente de confirmation du paiement par webhook sécurisé…</div>}{shareRequest.status==='pending_consent' && (<>{!shareRequest.myConsent ? (<><p className="muted">{shareRequest.isRequester ? 'Paiement validé. Indique la coordonnée que tu veux partager :' : 'Ton interlocuteur souhaite échanger vos contacts. Acceptes-tu ?'}</p><input className="contact-input" value={contactInput} onChange={e=>setContactInput(e.target.value)} placeholder="Ex : +221 77 000 00 00 ou @pseudo" maxLength={160}/><div className="age-actions"><button type="button" className="subtle-btn danger" onClick={()=>respondContactShare(false)}>Refuser</button><button type="button" className="primary-btn" disabled={contactInput.trim().length<3} onClick={()=>respondContactShare(true)}>Accepter et partager</button></div></>) : (<div className="notice">Tu as accepté. En attente du consentement de ton interlocuteur…</div>)}</>)}{shareRequest.status==='accepted' && (<div className="shared-result"><p>Consentement mutuel confirmé !</p><strong>Contact de ton interlocuteur : {shareRequest.partnerContact}</strong></div>)}{shareRequest.status==='declined' && <div className="notice">Demande refusée. Si un paiement a été confirmé, il a été crédité sur la session du demandeur.</div>}{shareRequest.status==='cancelled' && <div className="notice">Paiement annulé ou échoué.</div>}</div>)}</div></div>}{callPayModal&&<div className="report-overlay" onMouseDown={e=>e.target===e.currentTarget&&setCallPayModal(false)}><div className="report-card contact-modal"><button className="close-btn" onClick={()=>setCallPayModal(false)} aria-label="Fermer"><X size={16}/></button><div className="eyebrow">SALON AUDIO EN DIRECT</div><h3>Continuer l’appel au-delà de 2 min</h3>{callError&&<p className="error-text">{callError}</p>}{payConfig ? (<><p className="muted">Tarif de prolongation : <strong>{payConfig.callPrice ?? payConfig.price} {payConfig.currency}</strong>{creditBalance>0 ? ` · Ton crédit : ${creditBalance} ${payConfig.currency}` : ''}.</p><p className="muted">Une fois le paiement confirmé par webhook sécurisé, l’appel reprend immédiatement sans limite de temps.</p>{!payConfig.paymentsEnabled ? (<div className="notice">Les paiements sont actuellement désactivés par l’administrateur.</div>) : ((payConfig.callPrice ?? payConfig.price)===0 || creditBalance>=(payConfig.callPrice ?? payConfig.price)) ? (<button className="primary-btn" disabled={payBusy} onClick={()=>extendCall('')}>{payBusy?'Déblocage…':creditBalance>=(payConfig.callPrice ?? payConfig.price) && (payConfig.callPrice ?? payConfig.price)>0 ? `Utiliser mon crédit (${payConfig.callPrice ?? payConfig.price} F)` : 'Continuer gratuitement (0 F)'}</button>) : (<div className="provider-grid">{payConfig.providers?.wave ? <button className="primary-btn" disabled={payBusy} onClick={()=>extendCall('wave')}>Payer avec Wave ({payConfig.callPrice ?? payConfig.price} F)</button> : <div className="notice">Wave : non configuré (clés API manquantes côté serveur).</div>}{payConfig.providers?.orange_money ? <button className="primary-btn" disabled={payBusy} onClick={()=>extendCall('orange_money')}>Payer avec Orange Money ({payConfig.callPrice ?? payConfig.price} F)</button> : <div className="notice">Orange Money : non configuré (clés API manquantes côté serveur).</div>}</div>)}</>) : <p className="muted">Chargement…</p>}</div></div>}</div>;
}

export default function App(){
  const [online,setOnline]=useState(0);
  const [waiting,setWaiting]=useState(0);
  const [waitingByTheme,setWaitingByTheme]=useState({});
  const [chatOpen,setChatOpen]=useState(false);
  const [session,setSession]=useState(null);
  const [admin,setAdmin]=useState(false);
  const [legalTab,setLegalTab]=useState(null);
  const [ageGate,setAgeGate]=useState(false);
  const [ageBusy,setAgeBusy]=useState(false);
  const [theme,setTheme]=useState(()=>localStorage.getItem('jokkoo_theme')||'dark');
  const [error,setError]=useState('');
  async function connectChat(ageConfirmed=false){
    setAgeBusy(true);
    try{
      const s=await getSession(ageConfirmed);
      setSession(s);setChatOpen(true);setAgeGate(false);setError('');
    }catch(e){setError(e.message);}finally{setAgeBusy(false);}
  }
  function launch(){
    if(sessionStorage.getItem('jokkoo_token')&&sessionStorage.getItem('jokkoo_session_id')) connectChat(true);
    else{setError('');setAgeGate(true);}
  }
  useEffect(()=>{document.documentElement.dataset.theme=theme;localStorage.setItem('jokkoo_theme',theme);},[theme]);
  useEffect(()=>{
    const loadStats=()=>fetch(`${API}/api/public/stats`).then(r=>r.json()).then(d=>{setOnline(d.online||0);setWaiting(d.waiting||0);setWaitingByTheme(d.waitingByTheme||{});}).catch(()=>{});
    loadStats();
    const t=setInterval(loadStats,15000);
    return ()=>clearInterval(t);
  },[]);
  useEffect(()=>{
    if(!supabase) return;
    const key = session?.sessionId || `guest-${Math.random().toString(36).slice(2,10)}`;
    const lobby = supabase.channel('jokkoo:lobby', { config: { presence: { key } } });
    lobby
      .on('presence', { event: 'sync' }, () => {
        const state = lobby.presenceState();
        const entries = Object.values(state).flat();
        setOnline(entries.length);
      })
      .subscribe(async status => {
        if (status === 'SUBSCRIBED') await lobby.track({ online: true });
      });
    return () => { supabase.removeChannel(lobby); };
  },[session?.sessionId]);
  return <div className="app-shell"><div className="ambient ambient-one"/><div className="ambient ambient-two"/><Header online={online} waiting={waiting} onAdmin={()=>setAdmin(true)} onLegal={setLegalTab} theme={theme} onToggleTheme={()=>setTheme(t=>t==='dark'?'light':'dark')}/>{!chatOpen?<><main><section className="hero"><div className="hero-copy"><div className="eyebrow">LE HASARD FAIT BIEN LES CHOSES · 18+</div><h1>Une rencontre.<br/><span>Mille possibilités.</span></h1><p className="hero-text">Fais connaissance avec de nouvelles personnes, simplement. Une conversation anonyme à la fois, sans inscription et sans pression.</p><div className="hero-actions"><button className="primary-btn big" onClick={launch}>Commencer à discuter <ArrowRight size={18}/></button><div className="hero-proof"><span className="proof-icon"><ShieldCheck size={16}/></span><span>100% anonyme · 18+<br/><small>Pas de compte à créer</small></span></div></div>{error&&<p className="error-text">{error}</p>}<div className="hero-live"><span className="live-pulse"/><strong>{online}</strong> en ligne · <strong>{waiting}</strong> disponible(s) pour discuter</div></div><div className="hero-visual"><div className="orbit orbit-a"/><div className="orbit orbit-b"/><div className="orbit-core"><div className="core-glow"/><MessageCircle size={55}/><span>J</span></div><div className="float-card card-a"><span className="float-avatar purple"><Users size={17}/></span><div><strong>Nouvelle rencontre</strong><small>Une connexion inattendue</small></div><span className="float-dot"/></div><div className="float-card card-b"><span className="float-avatar blue"><MessageCircle size={17}/></span><div><strong>Conversation privée</strong><small>Juste vous deux</small></div><span className="float-dot"/></div><div className="spark spark-one">✦</div><div className="spark spark-two">✧</div></div></section><section className="trust-strip"><div><Users/><strong>{online} en ligne · {waiting} dispo</strong><span>statistiques en direct</span></div><div><Zap/><strong>Instantané</strong><span>échanges en temps réel</span></div><div><ShieldCheck/><strong>Adultes (18+)</strong><span>aucun compte nécessaire</span></div></section><section className="features" id="how"><div className="section-heading"><div className="eyebrow">L'EXPÉRIENCE JOKKOO</div><h2>Simple comme <span>bonjour.</span></h2><p>Pas de profil à remplir, pas de long formulaire. Juste une envie de parler.</p></div><div className="feature-grid"><article className="feature-card"><div className="feature-icon purple-bg"><Users/></div><h3>Rencontre aléatoire</h3><p>Le système te connecte automatiquement à une personne disponible.</p></article><article className="feature-card"><div className="feature-icon blue-bg"><MessageCircle/></div><h3>Discussion instantanée</h3><p>Échange des messages en direct dans un espace privé à deux.</p></article><article className="feature-card"><div className="feature-icon pink-bg"><Heart/></div><h3>À toi de décider</h3><p>Si le courant passe, demande à échanger vos contacts avec un accord mutuel.</p></article></div></section><section className="safety" id="safety"><div className="safety-icon"><ShieldCheck size={28}/></div><div><h3>Ta tranquillité compte.</h3><p>Les conversations sont privées et réservées aux adultes (18+). Tu peux quitter à tout moment, passer à une autre personne, bloquer ou signaler un comportement inapproprié. <button type="button" className="inline-link" onClick={()=>setLegalTab('privacy')}>Lire la politique de confidentialité</button>.</p></div><span className="safety-tag">SAFE SPACE · 18+</span></section><section className="bottom-cta"><div className="eyebrow">ET SI C'ÉTAIT LE DÉBUT DE QUELQUE CHOSE ?</div><h2>La prochaine conversation<br/><span>est peut-être la bonne.</span></h2><button className="primary-btn big" onClick={launch}>Je me lance <ArrowRight size={18}/></button></section></main><footer><a className="brand" href="#"><span className="brand-mark"><MessageCircle size={17}/></span>jokkoo<span className="brand-dot">.</span></a><span>© {new Date().getFullYear()} Jokkoo (18+). Parle librement, reste respectueux.</span><div><button type="button" onClick={()=>setLegalTab('privacy')}>Confidentialité</button><button type="button" onClick={()=>setLegalTab('terms')}>Conditions</button><a href="#how">À propos</a><button onClick={()=>setAdmin(true)}>Admin</button></div></footer></>:session&&<Chat session={session} onClose={()=>{setChatOpen(false);}} online={online} waiting={waiting} waitingByTheme={waitingByTheme}/>}<AnimatePresence>{admin&&<Admin onClose={()=>setAdmin(false)}/>}{legalTab&&<LegalModal initialTab={legalTab} onClose={()=>setLegalTab(null)}/>}{ageGate&&<AgeGateModal onConfirm={()=>connectChat(true)} onCancel={()=>setAgeGate(false)} onOpenLegal={setLegalTab} busy={ageBusy} error={error}/>}</AnimatePresence></div>;
}
