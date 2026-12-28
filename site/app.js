import React from 'react'
import { createRoot } from 'react-dom/client'
import Standalone from './Standalone.jsx'
import './style.css'
import './quick/quick.css'
import './quick/wallet-pay.css'
import './quick/records.css'
import './quick/private.css'
import './quick/sweep.css'
import './paycode.css'

createRoot(document.getElementById('root')).render(React.createElement(Standalone))
