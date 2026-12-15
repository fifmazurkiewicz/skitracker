import { useState } from 'react'
import { storage } from './lib/storage'
import { device } from './lib/api'
import Home from './screens/Home'
import MapScreen from './screens/MapScreen'

const LS_GROUP = 'skitracker.groupId'

export default function App() {
  const userId = device().id // anonimowe „konto” tego telefonu
  const [groupId, setGroupId] = useState<string | null>(() => storage.get(LS_GROUP))

  const open = (id: string) => { storage.set(LS_GROUP, id); setGroupId(id) }
  const exit = () => { storage.remove(LS_GROUP); setGroupId(null) } // wyjście z grupy / powrót do listy

  return groupId
    ? <MapScreen key={groupId} groupId={groupId} userId={userId} onExit={exit} />
    : <Home onOpen={open} />
}
