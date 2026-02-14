import { useState, useEffect, useCallback, useRef } from 'react'
import { supabase, isCloudEnabled } from './supabase'

// ── localStorage helpers ──
function loadLocal(key, fallback = {}) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch { return fallback }
}

function saveLocal(key, data) {
  try { localStorage.setItem(key, JSON.stringify(data)) } catch {}
}

// ── Merge strategy: combine data from two sources, keeping all truthy completions and latest field values ──
function mergeData(local, cloud) {
  if (!cloud) return local
  if (!local) return cloud
  const merged = { ...local }
  for (const key of Object.keys(cloud)) {
    if (!(key in merged)) {
      merged[key] = cloud[key]
    } else if (typeof cloud[key] === 'boolean') {
      // For completions: true wins (if completed on any device, keep it)
      merged[key] = merged[key] || cloud[key]
    } else if (typeof cloud[key] === 'string' && cloud[key] && !merged[key]) {
      // For text fields: non-empty wins
      merged[key] = cloud[key]
    }
  }
  return merged
}

// ── Main sync hook ──
export function useSyncedState(storageKey, initialValue = {}) {
  const [data, setData] = useState(() => loadLocal(storageKey, initialValue))
  const [syncStatus, setSyncStatus] = useState('idle') // idle | syncing | synced | error | offline
  const debounceRef = useRef(null)
  const lastSyncRef = useRef(null)

  // Save to localStorage immediately on every change
  useEffect(() => {
    saveLocal(storageKey, data)
  }, [storageKey, data])

  // Pull from cloud on mount
  useEffect(() => {
    if (!isCloudEnabled()) {
      setSyncStatus('offline')
      return
    }
    pullFromCloud()
  }, [storageKey])

  // Push to cloud after changes (debounced)
  useEffect(() => {
    if (!isCloudEnabled()) return
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      pushToCloud(data)
    }, 2000) // Wait 2s after last change before syncing
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [data, storageKey])

  const pullFromCloud = useCallback(async () => {
    if (!isCloudEnabled()) return
    try {
      setSyncStatus('syncing')
      const { data: rows, error } = await supabase
        .from('habit_data')
        .select('value')
        .eq('key', storageKey)
        .single()

      if (error && error.code !== 'PGRST116') { // PGRST116 = not found, that's ok
        console.error('Sync pull error:', error)
        setSyncStatus('error')
        return
      }

      if (rows?.value) {
        const cloudData = typeof rows.value === 'string' ? JSON.parse(rows.value) : rows.value
        setData(prev => {
          const merged = mergeData(prev, cloudData)
          saveLocal(storageKey, merged)
          return merged
        })
      }
      setSyncStatus('synced')
      lastSyncRef.current = new Date()
    } catch (err) {
      console.error('Sync pull error:', err)
      setSyncStatus('error')
    }
  }, [storageKey])

  const pushToCloud = useCallback(async (currentData) => {
    if (!isCloudEnabled()) return
    try {
      setSyncStatus('syncing')
      const { error } = await supabase
        .from('habit_data')
        .upsert({
          key: storageKey,
          value: currentData,
          updated_at: new Date().toISOString()
        }, { onConflict: 'key' })

      if (error) {
        console.error('Sync push error:', error)
        setSyncStatus('error')
        return
      }
      setSyncStatus('synced')
      lastSyncRef.current = new Date()
    } catch (err) {
      console.error('Sync push error:', err)
      setSyncStatus('error')
    }
  }, [storageKey])

  const forceSync = useCallback(async () => {
    await pullFromCloud()
  }, [pullFromCloud])

  return [data, setData, { syncStatus, forceSync, lastSync: lastSyncRef.current }]
}
