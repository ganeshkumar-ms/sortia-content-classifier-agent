// Friendly API & Guardrail Error Wrapper
async function safeFetch(url, options = {}) {
  const body = options?.body;
  let bodyBytes = 0;
  if (typeof body === 'string') {
    bodyBytes = new Blob([body]).size;
  } else if (typeof FormData !== 'undefined' && body instanceof FormData) {
    for (const val of body.values()) {
      bodyBytes += (val && typeof val === 'object' && typeof val.size === 'number') ? val.size : new Blob([String(val)]).size;
    }
  }
  if (bodyBytes > 5.5 * 1024 * 1024) {
    throw new Error('This file exceeds the 6 MB upload limit and cannot be accepted. Please upload a smaller file.');
  }
  let res;
  try {
    res = await fetch(url, options);
  } catch (err) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('No internet connection. Please check your network and retry.');
    }
    if (err && err.name === 'AbortError') {
      throw new Error('Request timed out before the server responded. Try a smaller file or shorter prompt.');
    }
    if (bodyBytes > 4 * 1024 * 1024 || (typeof FormData !== 'undefined' && body instanceof FormData)) {
      throw new Error('This file exceeds the 6 MB upload limit and cannot be accepted. Please upload a smaller file.');
    }
    throw new Error('Unable to connect right now. Please check your internet connection and try again.');
  }

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok) {
    let raw = '';
    try { raw = await res.clone().text(); } catch (_) {}
    if (raw.trim().startsWith('<!doctype') || raw.trim().startsWith('<html') || ct.includes('text/html')) {
      throw new Error(`API gateway returned HTML instead of JSON (HTTP ${res.status}). Check API routing or CloudFront edge configuration.`);
    }
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (_) {}
    if (res.status === 413) {
      throw new Error((parsed && parsed.message) || 'Payload too large (HTTP 413): File or text exceeds the 6 MB / 60,000-character safety limit.');
    }
    if (res.status === 429) {
      throw new Error('Rate limit reached (HTTP 429): Too many rapid requests (5 RPS / 10 burst limit). Please wait a few seconds and retry.');
    }
    if (res.status === 502 || res.status === 504) {
      throw new Error(`Gateway timeout / temporary backend error (HTTP ${res.status}): Processing exceeded the 29s API Gateway limit. Try a smaller document or retry.`);
    }
    if (parsed) {
      const rd = parsed.rejection_details;
      if (rd && (rd.title || rd.reason)) {
        throw new Error(`${rd.title || 'Blocked by Guardrail'}: ${rd.reason || parsed.message || ''}`.trim());
      }
      throw new Error(parsed.detail || parsed.message || `Request failed (HTTP ${res.status})`);
    }
    throw new Error(`Server returned HTTP ${res.status}: ${(raw || 'Empty response').slice(0, 180)}`);
  }

  if (ct.includes('text/html') && !String(url).includes('view-document') && !String(url).includes('/view')) {
    throw new Error(`Unexpected HTML response (HTTP ${res.status}) instead of JSON. Check API endpoint routing.`);
  }
  return res;
}

const API_BASE = import.meta.env.VITE_API_BASE || ''

export async function classifyContent({ file, text, conversationHistory = [] }) {
  const formData = new FormData()
  if (file) {
    formData.append('file', file)
  }
  if (text) {
    formData.append('text', text)
  }
  formData.append('conversation_history', JSON.stringify(conversationHistory))

  const res = await safeFetch(`${API_BASE}/api/classify`, {
    method: 'POST',
    body: formData
  })

  const textResp = await res.text()
  let data
  try {
    data = JSON.parse(textResp)
  } catch (e) {
    if (textResp.trim().startsWith('<!doctype') || textResp.trim().startsWith('<html')) {
      throw new Error(`CloudFront/API Gateway returned HTML (${res.status}). Verify /api/* routing.`)
    }
    throw new Error(`Invalid server response (${res.status}): ${textResp.slice(0, 150)}`)
  }

  if (!res.ok) {
    throw new Error(data.detail || data.message || `Request failed (${res.status})`)
  }

  return data
}

export async function createBatch({ files = [], batchName = '', targetStorageLocation = '' }) {
  const formData = new FormData()
  for (const f of files) {
    formData.append('files', f)
  }
  if (batchName) {
    formData.append('batch_name', batchName)
  }
  if (targetStorageLocation) {
    formData.append('target_storage_location', targetStorageLocation)
  }

  const res = await safeFetch(`${API_BASE}/api/batch/create`, {
    method: 'POST',
    body: formData
  })
  const textResp = await res.text()
  let data
  try {
    data = JSON.parse(textResp)
  } catch (e) {
    throw new Error(`Invalid server response (${res.status}): ${textResp.slice(0, 150)}`)
  }
  if (!res.ok) {
    throw new Error(data.detail || data.message || `Failed to create batch (${res.status})`)
  }
  return data
}

export async function createBatchFromPath({ folderPath = '', batchName = '', targetStorageLocation = '' }) {
  const res = await safeFetch(`${API_BASE}/api/batch/create-from-path`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: folderPath,
      batch_name: batchName,
      target_storage_location: targetStorageLocation,
    })
  })
  const textResp = await res.text()
  let data
  try {
    data = JSON.parse(textResp)
  } catch (e) {
    throw new Error(`Invalid server response (${res.status}): ${textResp.slice(0, 150)}`)
  }
  if (!res.ok) {
    throw new Error(data.detail || data.message || `Failed to scan folder location (${res.status})`)
  }
  return data
}

export async function updateBatchStorageLocation(batchId, targetStorageLocation) {
  const res = await safeFetch(`${API_BASE}/api/batch/${encodeURIComponent(batchId)}/store-location`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target_storage_location: targetStorageLocation })
  })
  if (!res.ok) throw new Error(`Failed to update storage location (${res.status})`)
  return res.json()
}

export async function getBatch(batchId) {
  const res = await safeFetch(`${API_BASE}/api/batch/${encodeURIComponent(batchId)}`)
  if (!res.ok) throw new Error(`Batch not found (${res.status})`)
  return res.json()
}

export async function retryBatch(batchId) {
  const res = await safeFetch(`${API_BASE}/api/batch/${encodeURIComponent(batchId)}/retry`, {
    method: 'POST'
  })
  if (!res.ok) throw new Error(`Failed to retry batch (${res.status})`)
  return res.json()
}

export async function rerunBatch(batchId, { files = [], batchSnapshot = null } = {}) {
  const formData = new FormData()
  for (const f of files) {
    if (f) formData.append('files', f)
  }
  if (batchSnapshot) {
    formData.append('batch_snapshot', JSON.stringify(batchSnapshot))
  }
  const res = await safeFetch(`${API_BASE}/api/batch/${encodeURIComponent(batchId)}/rerun`, {
    method: 'POST',
    body: formData
  })
  const textResp = await res.text()
  let data
  try {
    data = JSON.parse(textResp)
  } catch {
    throw new Error(`Invalid server response (${res.status}): ${textResp.slice(0, 150)}`)
  }
  if (!res.ok) throw new Error(data.detail || data.message || `Failed to rerun batch (${res.status})`)
  return data
}

export async function addFilesToBatch(batchId, { files = [], batchSnapshot = null } = {}) {
  const formData = new FormData()
  for (const f of files) {
    formData.append('files', f)
  }
  if (batchSnapshot) {
    formData.append('batch_snapshot', JSON.stringify(batchSnapshot))
  }
  const res = await safeFetch(`${API_BASE}/api/batch/${encodeURIComponent(batchId)}/add-files`, {
    method: 'POST',
    body: formData
  })
  const textResp = await res.text()
  let data
  try {
    data = JSON.parse(textResp)
  } catch {
    throw new Error(`Invalid server response (${res.status}): ${textResp.slice(0, 150)}`)
  }
  if (!res.ok) throw new Error(data.detail || data.message || `Failed to add files (${res.status})`)
  return data
}

export async function deleteBatchFile(batchId, docId, batchSnapshot = null) {
  const res = await safeFetch(`${API_BASE}/api/batch/${encodeURIComponent(batchId)}/files/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ batch_snapshot: batchSnapshot })
  })
  if (!res.ok) throw new Error(`Failed to remove file (${res.status})`)
  return res.json()
}

export async function deleteBatch(batchId) {
  const res = await safeFetch(`${API_BASE}/api/batch/${encodeURIComponent(batchId)}`, {
    method: 'DELETE'
  })
  if (!res.ok) throw new Error(`Failed to delete batch (${res.status})`)
  return res.json()
}

export function getBatchExportUrl(batchId) {
  return `${API_BASE}/api/batch/${encodeURIComponent(batchId)}/export`
}

export async function getOverview() {
  const res = await safeFetch(`${API_BASE}/api/overview`)
  if (!res.ok) return null
  return res.json()
}

export async function getResults({ q = '', category = '', status = '' } = {}) {
  const p = new URLSearchParams()
  if (q) p.append('q', q)
  if (category) p.append('category', category)
  if (status) p.append('status', status)
  const res = await safeFetch(`${API_BASE}/api/results?${p.toString()}`)
  if (!res.ok) return { results: [], total: 0 }
  return res.json()
}

export async function getExceptions() {
  const res = await safeFetch(`${API_BASE}/api/exceptions`)
  if (!res.ok) return { exceptions: [], total: 0 }
  return res.json()
}

export async function getBatches() {
  const res = await safeFetch(`${API_BASE}/api/batches`)
  if (!res.ok) return { batches: [], total: 0 }
  return res.json()
}
