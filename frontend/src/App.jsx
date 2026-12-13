import { ACCEPT_ATTR, guardSingleFile, guardFileList } from './utils/filePolicy.js'
import React, { useEffect, useRef, useState } from 'react'
import SortiaSidebar from './components/SortiaSidebar.jsx'
import SortiaResultCard from './components/SortiaResultCard.jsx'
import DocumentViewer from './components/DocumentViewer.jsx'
import BulkClassificationWorkspace from './components/BulkClassificationWorkspace.jsx'
import {
  classifyContent,
  getOverview,
  getResults,
  getExceptions,
  getBatches,
  getBatchExportUrl
} from './services/api.js'

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { hasError: false, error: null }
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, error }
  }
  componentDidCatch(error, errorInfo) {
    console.error('ErrorBoundary caught error:', error, errorInfo)
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="errorRecoveryBox">
          <div className="errorRecoveryTitle">Display Recovery</div>
          <div className="errorRecoveryMsg">{this.state.error?.message || 'Unable to render this classification card.'}</div>
        </div>
      )
    }
    return this.props.children
  }
}

const STORAGE_KEY = 'sortia_sessions_v1'

const GENERIC_GREETINGS = new Set([
  'hi', 'hello', 'hey', 'ji', 'hlo', 'yo', 'sup', 'namaste', 'hola', 'greetings',
  'good morning', 'good afternoon', 'good evening', 'how are you', 'how are u',
  'how r u', 'hows it going', 'whats up', 'ok', 'okay', 'thanks', 'thank you',
  'bro', 'dude', 'bhai', 'machan', 'yaar', 'buddy', 'man'
])

function isGreeting(text) {
  if (!text) return true
  const clean = text.trim().toLowerCase().replace(/[^\w\s]/g, '').replace(/\s+/g, ' ')
  if (clean.length <= 2) return true
  if (GENERIC_GREETINGS.has(clean)) return true
  return /^(?:hi+|h[ea]y+|h[ea]llo+|hlo|hola|greetings?|yo+|sup|namaste|bro|dude|bhai|yaar|buddy)(?:\s+(?:there|sortia|agent|bot|all|team|friend|buddy))?$/.test(clean) ||
         /^(?:(?:hi+|h[ea]y+|h[ea]llo+|hlo)\s+)?(?:how|hw)\s+(?:r|are|re)\s+(?:u|you|yu)(?:\s+doing)?$/.test(clean) ||
         /^(?:hru|whats?\s+up|hows?\s+it\s+going|hows?\s+u)$/.test(clean)
}

function shorten(str) {
  if (!str) return ''
  return String(str).trim().replace(/[…]+$/g, '').split(/\s+/).slice(0, 4).join(' ')
}


function _stripGreetingPrefix(raw, aiResponse) {
  const _isBlocked = Boolean(
    aiResponse && (
      aiResponse.rejected ||
      aiResponse.rejection_details ||
      aiResponse.guardrail_status === 'BLOCKED' ||
      aiResponse.guardrail_details?.blocked ||
      aiResponse.guardrails?.status === 'BLOCKED' ||
      aiResponse.guardrail_details?.guardrails?.status === 'BLOCKED'
    )
  )
  if (_isBlocked) {
    const g = aiResponse.guardrails || aiResponse.guardrail_details?.guardrails || {}
    const actionTitle = g.action === 'BLOCKED_PROMPT_INJECTION'
      ? 'Prompt Injection'
      : g.action === 'BLOCKED_SENSITIVE_CREDENTIALS'
        ? 'Sensitive Credentials'
        : g.action === 'BLOCKED_UNWANTED_CONTENT'
          ? 'Unsafe Request'
          : ''
    const rawAction = String(
      aiResponse.rejection_details?.title ||
      actionTitle ||
      g.triggered_rule ||
      aiResponse.guardrail_details?.reason ||
      g.action ||
      'Security Policy'
    )
      .replace(/^BLOCKED_/i, '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/[_-]+/g, ' ')
      .replace(/^(?:Security(?:\s*&\s*Credential)?|AI Safety)\s+Guardrail\s+Block:\s*/i, '')
      .replace(/[()\[\]:;,.!?/]+/g, ' ')
      .trim()
    const dangling = new Set(['a', 'an', 'the', 'of', 'for', 'with', 'and', 'or', 'in', 'on', 'to', 'by', 'at', 'from', 'as', 'is'])
    const words = rawAction.split(/\s+/).filter(Boolean).slice(0, 3)
    while (words.length > 1 && dangling.has(words[words.length - 1].toLowerCase())) words.pop()
    const cleanT = words.map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ') || 'Request'
    const out = /blocked/i.test(cleanT) ? cleanT : `${cleanT} Blocked`
    return out.split(/\s+/).slice(0, 4).join(' ')
  }
  const full = String(raw || '')
    .replace(/\s*[—–]+\s*$/g, '')
    .replace(/\s+(?:for|to|from)\s+(?:valued\s+customer|customer|client|[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*$/i, '')
    .trim()
  if (!full) return ''
  if (full.length > 60000) return 'Payload Too Large'
  if (/(.)\1{9,}/.test(full) || (full.length > 45 && !/\s/.test(full))) return 'Invalid Input'

  const subjMatch = full.match(/(?:^|\n)\s*(?:subject|title|topic|re)\s*:\s*([^\n]{4,60})/i)
  if (subjMatch && subjMatch[1] && !/^(?:dear|hello|hi|hey)\b/i.test(subjMatch[1].trim())) {
    return subjMatch[1]
      .trim()
      .replace(/\s+(?:for|to|from)\s+(?:valued\s+customer|customer|client|[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*$/i, '')
      .replace(/[,:;.!?-]+$/, '')
      .split(/\s+/)
      .slice(0, 4)
      .join(' ')
  }

  let cleaned = full.replace(/\s+/g, ' ')
  for (let i = 0; i < 4; i++) {
    const prev = cleaned
    cleaned = cleaned
      .replace(/^(?:dear|hello|hi|hey|good\s+(?:morning|afternoon|evening)|greetings|to\s+whom\s+it\s+may\s+concern)\b[^\n,.!?]*[,:.!?\n]*\s*/i, '')
      .replace(/^(?:(?:we|i)\s+hope\b[^.!?\n]*[.!?\n]*\s*)/i, '')
      .replace(/^(?:i\s+am\s+writing\s+to\s+[^.!?\n]*|please\s+find\s+(?:attached|below)\s+|thank\s+you\s+for\s+[^.!?\n]*[.!?\n]*\s*)/i, '')
      .replace(/^(?:can\s+you|please|kindly|could\s+you|would\s+you|i\s+want\s+to|i\s+need\s+to|help\s+me|make\s+this|make|rewrite|turn)\s+/i, '')
      .replace(/^(?:this|the|my|our|it|in|a|an)\s+/i, '')
      .trim()
    if (cleaned === prev) break
  }

  if (/^(?:dear|hello|hi|hey)\b/i.test(cleaned) || /hope\s+you(?:'re|\s+are)\s+doing\s+well/i.test(cleaned)) return ''

  const stop = new Set(['a', 'an', 'the', 'this', 'that', 'for', 'of', 'with', 'and', 'or', 'in', 'on', 'to', 'as', 'is', 'it', 'by', 'at', 'from'])
  const noParens = cleaned.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ')
  const rawWords = noParens.replace(/[,:;.!?()\[\]]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  const meaningful = rawWords.filter(w => !stop.has(w.toLowerCase()))
  const pick = (meaningful.length >= 2 ? meaningful : rawWords).slice(0, 4)
  while (pick.length > 1 && stop.has(pick[pick.length - 1].toLowerCase())) pick.pop()
  return pick.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

function _extractAiSemanticTitle(aiResponse) {
  if (!aiResponse || typeof aiResponse !== 'object') return ''
  if (
    aiResponse.rejected ||
    aiResponse.rejection_details ||
    aiResponse.guardrail_status === 'BLOCKED' ||
    aiResponse.guardrail_details?.blocked ||
    aiResponse.guardrails?.status === 'BLOCKED' ||
    aiResponse.guardrail_details?.guardrails?.status === 'BLOCKED'
  ) {
    return _stripGreetingPrefix('', aiResponse)
  }
  const titleFields = [
    aiResponse.classification_title,
    aiResponse.extracted_metadata?.document_title,
    aiResponse.redesigned_document?.title,
    aiResponse.basic?.title,
    aiResponse.omnichannel_payload?.campaign_name,
    Array.isArray(aiResponse.channels?.email?.subject_lines) ? aiResponse.channels.email.subject_lines[0] : aiResponse.channels?.email?.subject_lines,
    aiResponse.comparison_title,
    aiResponse.review_title,
    aiResponse.statement_title,
    aiResponse.migration_title,
    aiResponse.model_title,
    aiResponse.document_title,
    aiResponse.metadata?.title,
    aiResponse.dublin_core?.title,
    aiResponse.primary_category,
    aiResponse.primary_topic,
    Array.isArray(aiResponse.taxonomy) ? aiResponse.taxonomy[0]?.name : '',
    aiResponse.title,
  ]
  const prosePattern = /^(?:(?:the|this)\s+(?:document|file|text|notice|statement|message|content|draft|report)\s+(?:contains|has|shows|includes|lacks|is|presents|exhibits|reveals|requires)|there\s+are|several|multiple|overall|the\s+provided)/i
  for (const raw of titleFields) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    const firstClause = raw.split(/[.!?\n—–]/)[0].trim()
    if (prosePattern.test(firstClause) || firstClause.split(/\s+/).length > 9) continue
    const clean = _stripGreetingPrefix(firstClause)
    if (clean && !prosePattern.test(clean) && clean.split(/\s+/).length >= 2) {
      return clean.split(/\s+/).slice(0, 4).join(' ')
    }
  }
  return ''
}


function cleanTitle(str) {
  if (!str) return ''
  const cleaned = _stripGreetingPrefix(str)
  if (!cleaned) return ''
  return cleaned.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

function deriveSmartTitle(userText, fileName, aiResponse) {
  const _aiTitle = _extractAiSemanticTitle(aiResponse)
  if (_aiTitle) return _aiTitle

  try {
    if (aiResponse && (aiResponse.rejected || aiResponse.rejection_details || aiResponse.guardrail_status === 'BLOCKED' || aiResponse.guardrail_details?.blocked || aiResponse.guardrails?.status === 'BLOCKED')) {
      return shorten(_stripGreetingPrefix(userText, aiResponse), 42)
    }
    if (aiResponse && aiResponse.type === 'classification') {
      const customTitle = typeof aiResponse.classification_title === 'string' && aiResponse.classification_title.trim()
      if (customTitle) return shorten(cleanTitle(aiResponse.classification_title), 38)
      if (typeof aiResponse.primary_category === 'string' && aiResponse.primary_category.trim()) {
        return shorten(cleanTitle(aiResponse.primary_category), 38)
      }
    }
    if (userText && typeof userText === "string" && !isGreeting(userText)) {
      let clean = _stripGreetingPrefix(userText, aiResponse)
      clean = clean.replace(/^(?:can you|please|kindly|could you|would you|i want to|i need to|help me|can u|plz|tell me|classify|categorize|sort|identify)\s+/i, '')
      clean = clean.replace(/^(?:this|the|my|our|an?|some)\s+/i, '')
      clean = clean.replace(/^[?:!.,-\s]+/, '')
      if (clean.length > 2) {
        const words = clean.split(' ').slice(0, 5).join(' ')
        const capitalized = words.charAt(0).toUpperCase() + words.slice(1)
        return shorten(capitalized, 38)
      }
    }
  } catch (e) {
    console.warn('deriveSmartTitle error:', e)
  }

  return 'New conversation'
}

function formatTimestamp(ts) {
  if (!ts) return 'TODAY'
  const d = new Date(ts)
  if (isNaN(d.getTime())) return String(ts)
  const now = new Date()
  const diffDays = Math.floor((now - d) / 86400000)
  if (diffDays === 0) {
    return `TODAY · ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
  } else if (diffDays === 1) {
    return 'YESTERDAY'
  }
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }).toUpperCase()
}

function getPreview(messages) {
  try {
    if (!messages || !Array.isArray(messages) || messages.length === 0) return 'Content classification & routing assistant.'
    const lastAi = [...messages].reverse().find(m => m?.role === 'ai')
    const sumTxt = lastAi?.data?.summary
    if (typeof sumTxt === 'string' && sumTxt.trim()) {
      return sumTxt.slice(0, 90) + (sumTxt.length > 90 ? '...' : '')
    }
    const msgTxt = lastAi?.data?.message
    if (typeof msgTxt === 'string' && msgTxt.trim()) {
      return msgTxt.slice(0, 90) + (msgTxt.length > 90 ? '...' : '')
    }
    const docMsg = messages.find(m => m?.file?.name)
    if (docMsg?.file?.name) {
      return `Classified file: ${docMsg.file.name}`
    }
    const userMsg = messages.find(m => m?.role === 'user' && typeof m.content === 'string' && m.content && !isGreeting(m.content))
    if (userMsg?.content) {
      return userMsg.content.slice(0, 90) + (userMsg.content.length > 90 ? '...' : '')
    }
  } catch (e) {
    console.warn('getPreview error:', e)
  }
  return 'Predefined category classification & ambiguity check.'
}

export default function App() {
  const [view, setView] = useState('home')
  const [sessions, setSessions] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (!saved) return []
      const list = JSON.parse(saved).filter(s => s.messages && s.messages.length > 0)
      return list.map(s => {
        let t = s.title || 'New conversation'
        const _hasValidSavedTitle = s.title && !/^(?:new conversation|untitled|dear\b|hello\b|hi\b|hey\b|\d+[_-])/i.test(String(s.title).trim())
        if (!s.titleLocked && !_hasValidSavedTitle) {
          const firstUser = (s.messages || []).find(m => m.role === 'user' && !isGreeting(m.content))
          const firstFile = (s.messages || []).find(m => m.file?.name)
          const firstAi = (s.messages || []).find(m => m.role === 'ai' && m.data?.type === 'classification')
          if (firstUser || firstFile || firstAi) {
            t = deriveSmartTitle(firstUser?.content, firstFile?.file?.name, firstAi?.data)
          } else if (isGreeting(t)) {
            t = 'New conversation'
          }
        }
        return { ...s, title: t }
      }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    } catch {
      return []
    }
  })

  const [currentSessionId, setCurrentSessionId] = useState(null)
  const [messages, setMessages] = useState([])
  const [title, setTitle] = useState('New conversation')
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [inputVal, setInputVal] = useState('')
  const [copiedMsgId, setCopiedMsgId] = useState(null)
  const [editingMsgId, setEditingMsgId] = useState(null)
  const [editingText, setEditingText] = useState('')
  const [editingSize, setEditingSize] = useState(null)

  function handleCopyUserText(msgId, text) {
    const clean = String(text || '').trim()
    if (!clean) return
    navigator.clipboard?.writeText(clean).catch(() => {})
    setCopiedMsgId(msgId)
    setTimeout(() => setCopiedMsgId(prev => (prev === msgId ? null : prev)), 1500)
  }

  function handleStartEditUserText(msgId, text, e) {
    const clean = String(text || '').trim()
    if (!clean) return
    const grp = e?.currentTarget?.closest('.userMsgGroup')
    const textEl = grp?.querySelector('.bubble.user > div:last-child')
    const tRect = textEl?.getBoundingClientRect()
    setEditingSize(tRect ? { innerWidth: tRect.width, height: tRect.height } : null)
    setEditingMsgId(msgId)
    setEditingText(clean)
  }

  function handleSaveEditUserText(msgIdx, newText) {
    const clean = String(newText || '').trim()
    if (!clean || loading) return
    const truncated = messages.slice(0, msgIdx)
    setEditingMsgId(null)
    setEditingText('')
    setEditingSize(null)
    const nextT = msgIdx === 0 ? deriveSmartTitle(clean, null, null) : null
    if (nextT) setTitle(nextT)
    setMessages(truncated)
    setSessions(prev => prev.map(s => {
      if (s.id !== currentSessionId) return s
      const updatedTitle = (nextT && !s.titleLocked) ? nextT : s.title
      return { ...s, title: updatedTitle, messages: truncated }
    }))
    executeSend(clean, null, currentSessionId, truncated, nextT)
  }
  const [selectedFile, setSelectedFile] = useState(null)

  useEffect(() => {
    const extractFiles = (dt) => {
      if (!dt) return []
      if (dt.files && dt.files.length > 0) return Array.from(dt.files)
      if (dt.items) {
        return Array.from(dt.items).filter(it => it.kind === 'file').map(it => it.getAsFile()).filter(Boolean)
      }
      return []
    }
    const onDragOver = (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault()
    }
    const onDrop = (e) => {
      const files = extractFiles(e.dataTransfer)
      if (files.length > 0) {
        e.preventDefault()
        const _ok = guardSingleFile(files[0]); if (_ok) setSelectedFile(_ok)
      }
    }
    const onPaste = (e) => {
      const files = extractFiles(e.clipboardData)
      if (files.length > 0) {
        e.preventDefault()
        const _ok = guardSingleFile(files[0]); if (_ok) setSelectedFile(_ok)
      }
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('paste', onPaste)
    }
  }, [])
  const [loading, setLoading] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [activeViewerDoc, setActiveViewerDoc] = useState(null)
  const [showBulkModal, setShowBulkModal] = useState(false)
  const [activeBulkBatch, setActiveBulkBatch] = useState(null)

  function handleBatchSaved(batchObj) {
    if (!batchObj || !batchObj.batch_id) return
    const sessId = `bulk_${batchObj.batch_id}`
    const batchTitle = `Bulk · ${batchObj.batch_name || batchObj.batch_id}`
    const locTxt = batchObj.target_storage_location ? ` · Location: ${batchObj.target_storage_location}` : ''
    const summaryText = `Bulk classification (${batchObj.total_files || 0} files, ${batchObj.classified_count || 0} routed${locTxt})`
    const synthMessages = [
      {
        id: `${sessId}_u`,
        role: 'user',
        content: `Bulk classification batch: ${batchObj.batch_name || batchObj.batch_id}${locTxt}`,
      },
      {
        id: `${sessId}_a`,
        role: 'ai',
        data: {
          type: 'chat',
          message: `${summaryText}. Click "Bulk Classify" or select this session in the sidebar to inspect all grouped similar documents, owner/organization names, and unique entity IDs.`,
        },
      },
    ]
    setSessions(prev => {
      const existing = prev.find(s => s.id === sessId)
      const updated = {
        id: sessId,
        title: existing?.titleLocked ? existing.title : batchTitle,
        titleLocked: existing?.titleLocked || true,
        isBulkBatch: true,
        batchData: batchObj,
        timestamp: formatTimestamp(new Date()),
        updatedAt: Date.now(),
        messages: synthMessages,
      }
      return [updated, ...prev.filter(s => s.id !== sessId)]
    })
  }

  const fileInputRef = useRef(null)
  const homeFileInputRef = useRef(null)
  const messagesRef = useRef(null)
  useEffect(() => {
    const cleanForStorage = sessions
      .filter(s => s.messages && s.messages.length > 0)
      .map(s => ({
        ...s,
        messages: s.messages.map(m =>
          m.file ? { ...m, file: { name: m.file.name, size: m.file.size, type: m.file.type } } : m
        )
      }))
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cleanForStorage))
  }, [sessions])

  const scrollToLatest = () => {
    setTimeout(() => {
      const container = messagesRef.current
      if (!container) return
      const lastMsg = messages[messages.length - 1]
      if (!loading && lastMsg?.role === 'ai') {
        const aiCards = container.querySelectorAll('.bubble.ai')
        const lastAi = aiCards[aiCards.length - 1]
        if (lastAi) {
          const containerRect = container.getBoundingClientRect()
          const aiRect = lastAi.getBoundingClientRect()
          const targetTop = Math.max(0, container.scrollTop + (aiRect.top - containerRect.top) - 16)
          container.scrollTo({ top: targetTop, behavior: 'smooth' })
          return
        }
      }
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' })
    }, 60)
  }

  useEffect(() => {
    if (view === 'chat') {
      scrollToLatest()
    }
  }, [messages, loading, view])

  function clearSelectedFile() {
    setSelectedFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (homeFileInputRef.current) homeFileInputRef.current.value = ''
  }

  function goHome() {
    setCurrentSessionId(null)
    setMessages([])
    clearSelectedFile()
    setActiveViewerDoc(null)
    setView('home')
  }

  function handleNewChat() {
    setCurrentSessionId(null)
    setMessages([])
    setTitle('New conversation')
    setEditingTitle(false)
    setTitleDraft('')
    clearSelectedFile()
    setActiveViewerDoc(null)
    setView('chat')
  }

  function handleLoadSession(id) {
    const sess = sessions.find(s => s.id === id)
    if (!sess) return
    const isBulk = Boolean(
      sess.isBulkBatch ||
      String(sess.id || '').startsWith('bulk_') ||
      String(sess.title || '').startsWith('Bulk ·')
    )
    if (isBulk) {
      setSidebarOpen(false)
      let batchObj = sess.batchData || null
      if (!batchObj) {
        try {
          const savedBulk = JSON.parse(localStorage.getItem('sortia_bulk_batches_v1') || '[]')
          const bId = String(sess.id || '').replace(/^bulk_/, '')
          batchObj = savedBulk.find(b => b.batch_id === bId) || null
        } catch {
          batchObj = null
        }
      }
      setActiveBulkBatch(batchObj)
      setShowBulkModal(true)
      return
    }
    setCurrentSessionId(sess.id)
    setMessages(sess.messages || [])
    setTitle(sess.title || 'New conversation')
    setEditingTitle(false)
    setTitleDraft('')
    clearSelectedFile()
    setActiveViewerDoc(null)
    setView('chat')
  }

  function handleRenameSession(id, newTitle) {
    const clean = (newTitle || '').trim()
    if (!clean) return
    setSessions(prev => prev.map(s => (s.id === id ? { ...s, title: clean, titleLocked: true } : s)))
    if (id === currentSessionId) {
      setTitle(clean)
    }
  }

  function handleDeleteSession(id) {
    const idx = sessions.findIndex(s => s.id === id)
    const remaining = sessions.filter(s => s.id !== id)
    setSessions(remaining)
    if (id === currentSessionId) {
      if (remaining.length > 0) {
        const nextSess = remaining[idx >= 0 && idx < remaining.length ? idx : remaining.length - 1]
        setCurrentSessionId(nextSess.id)
        setMessages(nextSess.messages || [])
        setTitle(nextSess.title || 'New conversation')
        setActiveViewerDoc(null)
        setView('chat')
      } else {
        setCurrentSessionId(null)
        setMessages([])
        setTitle('New conversation')
        setActiveViewerDoc(null)
      }
    }
  }

  function commitTitle() {
    const clean = titleDraft.trim()
    setEditingTitle(false)
    if (!clean) return
    setTitle(clean)
    if (currentSessionId) {
      handleRenameSession(currentSessionId, clean)
    }
  }

  function openDocument(fileObj, docMeta) {
    if (!fileObj && !docMeta) return
    const viewUrl = fileObj?.previewUrl || docMeta?.view_url || null
    const downloadUrl = docMeta?.url || fileObj?.previewUrl || null
    setActiveViewerDoc({
      name: fileObj?.name || docMeta?.filename || 'Document',
      viewUrl,
      downloadUrl,
      preview: docMeta?.preview || '',
      rawMeta: docMeta || { size: fileObj?.size, content_type: fileObj?.type }
    })
  }

  async function executeSend(rawText, fileObj, targetSessionId) {
    let cleanText = (rawText || '').trim()
    if (/^(?:retry|try\s+again|resend|re-?run)[\s!.,?]*$/i.test(cleanText) && !fileObj && window.__lastAgentSubmit) {
      cleanText = window.__lastAgentSubmit.text || cleanText
      fileObj = window.__lastAgentSubmit.file || null
    } else if (cleanText || fileObj) {
      window.__lastAgentSubmit = { text: cleanText, file: fileObj || null }
    }
    if (!cleanText && !fileObj) return
    if (loading) return

    let sid = targetSessionId
    if (!sid) {
      sid = `sortia_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      setCurrentSessionId(sid)
    }

    let previewUrl = null
    if (fileObj) {
      try {
        previewUrl = URL.createObjectURL(fileObj)
      } catch (e) {
        console.warn('Blob URL creation warning:', e)
      }
    }

    const userMsg = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: cleanText,
      file: fileObj
        ? { name: fileObj.name, size: fileObj.size, type: fileObj.type, previewUrl }
        : null
    }

    const prevList = sid === currentSessionId ? messages : (sessions.find(s => s.id === sid)?.messages || [])
    const nextList = [...prevList, userMsg]
    setMessages(nextList)
    setInputVal('')
    clearSelectedFile()
    setLoading(true)

    const initialTitle = deriveSmartTitle(cleanText, fileObj?.name, null)
    setSessions(prev => {
      const exists = prev.find(s => s.id === sid)
      if (exists) {
        const shouldUpdate = !exists.titleLocked && (exists.title === 'New conversation' || isGreeting(exists.title)) && initialTitle !== 'New conversation'
        const updatedTitle = shouldUpdate ? initialTitle : exists.title
        if (updatedTitle !== exists.title) setTitle(updatedTitle)
        const updated = { ...exists, title: updatedTitle, updatedAt: Date.now(), messages: nextList }
        return [updated, ...prev.filter(s => s.id !== sid)]
      }
      setTitle(initialTitle)
      const newSess = { id: sid, title: initialTitle, titleLocked: false, createdAt: Date.now(), updatedAt: Date.now(), messages: nextList }
      return [newSess, ...prev.filter(s => s.id !== sid)]
    })

    const isRetryOrRefine = !fileObj && /\b(retry|try again|re-?analyze|re-?classify|redo|more specific|be more specific|more detail|deeper)\b/i.test(cleanText)
    const priorFileMsg = isRetryOrRefine
      ? [...prevList].reverse().find(m => m.role === 'user' && typeof File !== 'undefined' && m.file instanceof File)
      : null
    const effectiveFile = fileObj || priorFileMsg?.file || null

    const apiHistory = prevList.slice(-6).map(m => ({
      role: m.role === 'ai' ? 'assistant' : 'user',
      content: m.role === 'ai'
        ? (m.data?.type === 'classification'
            ? JSON.stringify({
                title: m.data.classification_title,
                primary_category: m.data.primary_category,
                secondary_classifications: m.data.secondary_classifications,
                summary: m.data.summary,
                candidates: (m.data.candidates || []).slice(0, 4),
                ambiguity: m.data.ambiguity,
                routing: m.data.routing_decision,
                governance: m.data.governance,
              }).slice(0, 2400)
            : (m.data?.summary || m.data?.message || m.data?.primary_category || 'Classification generated'))
        : (m.content || (m.file ? `Uploaded ${m.file.name}` : ''))
    }))

    try {
      const [result] = await Promise.all([
        classifyContent({
          file: effectiveFile,
          text: cleanText,
          conversationHistory: apiHistory
        }),
        new Promise(res => setTimeout(res, 900))
      ])

      const docMeta = result?.document || null
      const enrichedList = nextList.map(m =>
        m.id === userMsg.id && docMeta ? { ...m, docMeta } : m
      )

      const aiMsg = {
        id: `a_${Date.now()}`,
        role: 'ai',
        data: result
      }

      const finalMessages = [...enrichedList, aiMsg]
      setMessages(finalMessages)

      if (docMeta && activeViewerDoc && activeViewerDoc.name === docMeta.filename) {
        setActiveViewerDoc(prev => prev ? {
          ...prev,
          viewUrl: docMeta.view_url || prev.viewUrl,
          downloadUrl: docMeta.url || prev.downloadUrl,
          preview: docMeta.preview || prev.preview,
          rawMeta: docMeta
        } : prev)
      }

      const aiTitle = deriveSmartTitle(cleanText, fileObj?.name, result)
      let resolvedHeaderTitle = null
      setSessions(prev => {
        const target = prev.find(s => s.id === sid)
        if (!target) return prev
        const isSemanticResult = Boolean(
          result?.type === 'classification' ||
          result?.rejected ||
          result?.rejection_details ||
          result?.guardrail_status === 'BLOCKED' ||
          result?.guardrail_details?.blocked ||
          result?.guardrails?.status === 'BLOCKED'
        )
        const shouldUpgrade = !target.titleLocked && aiTitle && aiTitle !== 'New conversation' && (
          target.title === 'New conversation' ||
          isGreeting(target.title) ||
          isSemanticResult
        )
        const nextTitle = shouldUpgrade ? aiTitle : target.title
        resolvedHeaderTitle = nextTitle
        const updated = { ...target, title: nextTitle, updatedAt: Date.now(), messages: finalMessages }
        return [updated, ...prev.filter(s => s.id !== sid)]
      })
      if (resolvedHeaderTitle) {
        setTitle(resolvedHeaderTitle)
      } else if (aiTitle && aiTitle !== 'New conversation') {
        setTitle(aiTitle)
      }
    } catch (err) {
      const errMsg = {
        id: `err_${Date.now()}`,
        role: 'ai',
        data: {
          type: 'chat',
          message: `Sorry, I ran into an issue classifying that content: ${err.message}. Please try again.`
        }
      }
      const errList = [...nextList, errMsg]
      setMessages(errList)
      setSessions(prev => prev.map(s => (s.id === sid ? { ...s, updatedAt: Date.now(), messages: errList } : s)))
    } finally {
      setLoading(false)
    }
  }

  function handleHomeStart(e) {
    if (e) e.preventDefault()
    const cleanText = inputVal.trim()
    if (!cleanText && !selectedFile) return

    const newId = `sortia_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    const initialTitle = deriveSmartTitle(cleanText, selectedFile?.name, null)

    setCurrentSessionId(newId)
    setMessages([])
    setTitle(initialTitle)
    setActiveViewerDoc(null)
    setView('chat')

    executeSend(cleanText, selectedFile, newId)
  }

  function handleChatSubmit(e) {
    e.preventDefault()
    if (!inputVal.trim() && !selectedFile) return
    executeSend(inputVal, selectedFile, currentSessionId)
  }

  return (
    <div className="app">
      <div className="aurora" />
      <div className="grid" />

      {view === 'home' && (
        <section id="home">
          <header>
            <div className="word" onClick={goHome} style={{ cursor: 'pointer' }}>SORTIA</div>
            <button
              className="enter"
              id="enter"
              type="button"
              onClick={() => {
                handleNewChat()
                setView('chat')
              }}
            >
              ENTER WORKSPACE ↗
            </button>
          </header>

          <main className="home">
            <div className="eyebrow">CONTENT CLASSIFIER</div>
            <h1>
              Know the type.<br />
              <span>Choose the path.</span>
            </h1>
            <p className="sub">
              Classify documents, communications, invoices, policies, and technical specs into predefined categories with confidence scores and ambiguity review detection.
            </p>

            <div className="promptGlow">
              <form className="prompt" onSubmit={handleHomeStart}>
                <input
                  ref={homeFileInputRef}
                  className="fileInput"
                  type="file" accept={ACCEPT_ATTR}
                  onChange={e => {
                    if (e.target.files && e.target.files[0]) {
                      const _ok = guardSingleFile(e.target.files[0]); if (_ok) setSelectedFile(_ok); e.target.value = ""
                    }
                  }}
                />
                <button
                  className="startAttach"
                  type="button"
                  aria-label="Add file"
                  title="Attach document to classify"
                  onClick={() => homeFileInputRef.current?.click()}
                >
                  <svg className="icon" viewBox="0 0 24 24" width="18" height="18">
                    <path d="m21.4 11.6-8.9 8.9a6 6 0 0 1-8.5-8.5l9.3-9.3a4 4 0 0 1 5.7 5.7l-9.3 9.3a2 2 0 0 1-2.8-2.8l8.6-8.6" />
                  </svg>
                </button>
                <button
                  className="bulkPinBtn"
                  type="button"
                  aria-label="Bulk Classification"
                  title="Bulk File Classification Workspace (Upload 100s of files, folders, or directory location)"
                  onClick={() => setShowBulkModal(true)}
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
                  </svg>
                </button>
                <input
                  id="startInput"
                  value={inputVal}
                  onChange={e => setInputVal(e.target.value)}
                  placeholder="Ask SORTIA or attach a file..."
                  aria-label="Start conversation"
                />
                <button className="send" type="submit" aria-label="Send">
                  <svg className="icon" viewBox="0 0 24 24" width="18" height="18">
                    <path d="M5 12h13" />
                    <path d="m13 7 5 5-5 5" />
                  </svg>
                </button>
              </form>
            </div>

            {selectedFile && (
              <div style={{ display: 'flex', justifyContent: 'center', width: '100%', margin: '8px auto 0' }}>
                <div className="filePill">
                  <span>Attached · {selectedFile.name} ({(selectedFile.size / 1024).toFixed(1)} KB)</span>
                  <button
                    className="filePillRemove"
                    type="button"
                    onClick={clearSelectedFile}
                  >
                    ✕
                  </button>
                </div>
              </div>
            )}

            <div className="recentHead">
              <span>RECENT CONVERSATIONS</span>
            </div>

            <div className="cards">
              {sessions.length === 0 ? (
                <div className="card emptyCard">
                  <small>READY TO CLASSIFY</small>
                  <b>No previous conversations yet</b>
                  <p>Paste any content or attach a file above to identify its category.</p>
                </div>
              ) : (
                sessions.slice(0, 3).map(session => (
                  <button
                    key={session.id}
                    className="card"
                    type="button"
                    onClick={() => handleLoadSession(session.id)}
                  >
                    <small>{formatTimestamp(session.updatedAt || session.createdAt)}</small>
                    <b>{session.title || 'New conversation'}</b>
                    <p>{getPreview(session.messages)}</p>
                  </button>
                ))
              )}
              {sessions.length > 3 && (
                <button
                  type="button"
                  className="seeMoreOnly"
                  onClick={() => { setSidebarOpen(window.innerWidth <= 768); setView('chat'); }}
                >
                  SEE MORE <span>+</span>
                </button>
              )}
            </div>
          </main>
        </section>
      )}

      {view === 'chat' && (
        <section className="chatPage" id="chatPage">
          <div className={`layout${activeViewerDoc ? ' withViewer' : ''}`}>
            <SortiaSidebar
              sessions={sessions}
              currentSessionId={currentSessionId}
              onNew={handleNewChat}
              onLoad={handleLoadSession}
              onClose={() => setSidebarOpen(false)}
              isOpen={sidebarOpen}
              onRename={handleRenameSession}
              onDelete={handleDeleteSession}
            />

            <main className="chat">
              <div className="chatHead">
                <div>
                  {editingTitle ? (
                    <input
                      autoComplete="off"
                      autoFocus
                      className="titleInput"
                      value={titleDraft}
                      maxLength={60}
                      onChange={e => setTitleDraft(e.target.value)}
                      onBlur={commitTitle}
                      onKeyDown={e => {
                        if (e.key === 'Enter') commitTitle()
                        if (e.key === 'Escape') setEditingTitle(false)
                      }}
                    />
                  ) : (
                    <b
                      id="title"
                      className="titleEditable"
                      title="Click to rename"
                      onClick={() => {
                        setTitleDraft(title)
                        setEditingTitle(true)
                      }}
                    >
                      {title}
                    </b>
                  )}
                  <small>CONTENT CLASSIFICATION WORKSPACE</small>
                </div>

                <div className="mobileActions">
                  <button
                    className="mobileMenu"
                    type="button"
                    onClick={() => setSidebarOpen(true)}
                  >
                    <svg className="icon" viewBox="0 0 24 24" width="16" height="16">
                      <path d="M5 7h14M5 12h14M5 17h14" />
                    </svg>
                    <span>RECENT</span>
                  </button>
                  <button
                    className="ghost"
                    id="back"
                    type="button"
                    onClick={goHome}
                  >
                    <svg className="icon" viewBox="0 0 24 24" width="16" height="16">
                      <path d="m3 10 9-7 9 7" />
                      <path d="M5 9v11h14V9" />
                      <path d="M9 20v-6h6v6" />
                    </svg>
                    <span style={{ marginLeft: '7px' }}>HOME</span>
                  </button>
                </div>
              </div>

              <div className="messages" ref={messagesRef} id="messages" aria-live="polite">
                {messages.length === 0 && !loading && (
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', color: '#849bb4', maxWidth: '520px', margin: '0 auto', padding: '24px' }}>
                    <div style={{ display: 'inline-flex', padding: '13px', borderRadius: '14px', background: 'rgba(7, 140, 255, 0.1)', border: '1px solid rgba(7, 140, 255, 0.25)', color: '#38bdf8', marginBottom: '14px' }}>
                      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                      </svg>
                    </div>
                    <b style={{ display: 'block', color: '#fff', fontSize: '18px' }}>Start a new classification with SORTIA</b>
                    <p style={{ fontSize: '14.5px', lineHeight: '1.65', marginTop: '10px', marginBottom: 0 }}>
                      Upload an invoice, contract, SOP, policy, or technical guide below to determine its primary category, confidence ranking, ambiguity signals, and target repository route.
                    </p>
                  </div>
                )}

                {messages.map((msg, idx) => {
                  if (msg.role === 'user') {
                    const hasUserText = Boolean(msg.content && String(msg.content).trim())
                    const isEditing = editingMsgId === msg.id
                    return (
                      <div key={msg.id} className="userMsgGroup">
                        <div className="bubble user">
                          {msg.file && (
                            <div className="userFileBadgeRow">
                              <div className="userFileMeta">
                                <svg className="icon" viewBox="0 0 24 24" width="14" height="14">
                                  <path d="m21.4 11.6-8.9 8.9a6 6 0 0 1-8.5-8.5l9.3-9.3a4 4 0 0 1 5.7 5.7l-9.3 9.3a2 2 0 0 1-2.8-2.8l8.6-8.6" />
                                </svg>
                                <b>{msg.file.name}</b>
                                <span className="userFileSize">({(msg.file.size / 1024).toFixed(1)} KB)</span>
                              </div>
                              <button
                                type="button"
                                className="userFileViewBtn"
                                onClick={() => openDocument(msg.file, msg.docMeta)}
                              >
                                Open ↗
                              </button>
                            </div>
                          )}
                          {isEditing ? (
                            <div
                              className="userInlineWrap"
                              style={editingSize ? { minWidth: `${editingSize.innerWidth}px`, minHeight: `${editingSize.height}px` } : undefined}
                            >
                              <div className="userInlineMirror" aria-hidden="true">{editingText + '\u200b'}</div>
                              <textarea
                                className="userInlineTextarea"
                                value={editingText}
                                onFocus={e => {
                                  const len = e.currentTarget.value.length
                                  e.currentTarget.setSelectionRange(len, len)
                                }}
                                onChange={e => setEditingText(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault()
                                    handleSaveEditUserText(idx, editingText)
                                  } else if (e.key === 'Escape') {
                                    setEditingMsgId(null)
                                    setEditingText('')
                                    setEditingSize(null)
                                  }
                                }}
                                autoFocus
                              />
                            </div>
                          ) : (
                            hasUserText && <div>{msg.content}</div>
                          )}
                        </div>
                        {hasUserText && (
                          <div className="userMsgActions">
                            {isEditing ? (
                              <>
                                <button
                                  type="button"
                                  className="userInlineCancelBtn"
                                  onClick={() => {
                                    setEditingMsgId(null)
                                    setEditingText('')
                                    setEditingSize(null)
                                  }}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  className="userInlineSaveBtn"
                                  disabled={!editingText.trim()}
                                  onClick={() => handleSaveEditUserText(idx, editingText)}
                                >
                                  Send
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className={`userMsgActionBtn${copiedMsgId === msg.id ? ' copied' : ''}`}
                                  onClick={() => handleCopyUserText(msg.id, msg.content)}
                                  title={copiedMsgId === msg.id ? 'Copied' : 'Copy'}
                                  aria-label="Copy"
                                >
                                  {copiedMsgId === msg.id ? (
                                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                      <polyline points="20 6 9 17 4 12" />
                                    </svg>
                                  ) : (
                                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                    </svg>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="userMsgActionBtn"
                                  onClick={e => handleStartEditUserText(msg.id, msg.content, e)}
                                  title="Edit"
                                  aria-label="Edit"
                                >
                                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M12 20h9" />
                                    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                                  </svg>
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  }

                  if (msg.role === 'ai') {
                    return (
                      <div key={msg.id} className="bubble ai">
                        <ErrorBoundary>
                          <SortiaResultCard
                            data={msg.data}
                            guardrails={msg.data?.guardrails || msg.guardrails}
                            onFollowUp={(prompt) => executeSend(prompt, null, currentSessionId)}
                          />
                        </ErrorBoundary>
                      </div>
                    )
                  }

                  return null
                })}

                {loading && (
                  <div className="thinking">
                    <span className="thinkName">SORTIA</span>
                    <span className="bars">
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                  </div>
                )}
              </div>

              <div className="composerArea">
                {selectedFile && (
                  <div style={{ display: 'flex', justifyContent: 'center', width: '100%', margin: '0 auto 10px' }}>
                    <div className="attachedRow composerAttached">
                      <span className="attachChip">
                        <span className="attachName">{selectedFile.name}</span>
                        <button
                          type="button"
                          className="attachRemove"
                          aria-label={`Remove ${selectedFile.name}`}
                          onClick={() => { setSelectedFile(null); if (fileInputRef.current) fileInputRef.current.value = '' }}
                        >
                          ×
                        </button>
                      </span>
                    </div>
                  </div>
                )}
                <div className="composer">
                  <form id="form" onSubmit={handleChatSubmit}>
                    <input
                      ref={fileInputRef}
                      className="fileInput"
                      type="file" accept={ACCEPT_ATTR}
                      onChange={e => {
                        if (e.target.files && e.target.files[0]) {
                          const _ok = guardSingleFile(e.target.files[0]); if (_ok) setSelectedFile(_ok); e.target.value = ""
                        }
                      }}
                    />
                    <button
                      className="plus"
                      type="button"
                      aria-label="Add file"
                      title="Attach document"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <svg className="icon" viewBox="0 0 24 24" width="18" height="18">
                        <path d="m21.4 11.6-8.9 8.9a6 6 0 0 1-8.5-8.5l9.3-9.3a4 4 0 0 1 5.7 5.7l-9.3 9.3a2 2 0 0 1-2.8-2.8l8.6-8.6" />
                      </svg>
                    </button>
                    <button
                      className="bulkPinBtn"
                      type="button"
                      aria-label="Bulk Classification"
                      title="Bulk File Classification Workspace (Upload 100s of files, folders, or directory location)"
                      onClick={() => setShowBulkModal(true)}
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
                      </svg>
                    </button>
                    <input
                      id="input"
                      value={inputVal}
                      onChange={e => setInputVal(e.target.value)}
                      placeholder="Message SORTIA or attach a document..."
                      maxLength={2000}
                      autoComplete="off"
                      aria-label="Message"
                    />
                    <button className="chatSend" type="submit" aria-label="Send">
                      <svg className="icon" viewBox="0 0 24 24" width="18" height="18">
                        <path d="M5 12h13" />
                        <path d="m13 7 5 5-5 5" />
                      </svg>
                    </button>
                  </form>
                </div>
                <div className="fine">
                  CONTENT CLASSIFIER · SECURE &amp; SANITIZED
                </div>
              </div>
            </main>

            {activeViewerDoc && (
              <DocumentViewer
                doc={activeViewerDoc}
                onClose={() => setActiveViewerDoc(null)}
              />
            )}
          </div>
        </section>
      )}

      {/* BULK FILE CLASSIFICATION MODAL WORKSPACE */}
      {showBulkModal && (
        <div className="srtModalBackdrop" onClick={() => { setShowBulkModal(false); setActiveBulkBatch(null) }}>
          <div className="srtModalCard bulkModalCard" onClick={e => e.stopPropagation()}>
            <BulkClassificationWorkspace
              initialBatch={activeBulkBatch}
              onBatchSaved={handleBatchSaved}
              onClose={() => { setShowBulkModal(false); setActiveBulkBatch(null) }}
            />
          </div>
        </div>
      )}
    </div>
  )
}

