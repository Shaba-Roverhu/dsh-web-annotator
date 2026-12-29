import http from 'node:http'
import {randomUUID} from 'node:crypto'
const path = '/' + randomUUID()
const server = http.createServer((req,res)=>{
  if(req.method!=='GET' || (req.url!==path && req.url!==path+'/button.js')) { res.writeHead(404);res.end();return }
  res.setHeader('Cache-Control','no-store')
  if (req.url.endsWith('.js')) {
    res.setHeader('Content-Type','application/javascript')
    res.end("document.querySelector('button').onclick=()=>{document.querySelector('output').value++}")
    return
  }
  res.setHeader('Content-Type','text/html; charset=utf-8')
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'")
  res.end([
    '<!doctype html><html lang=zh><meta charset=utf-8><title>智能标注 · 网页验收页</title>',
    '<style>body{padding:42px;margin:0;background:#f5f8fd;color:#1e3350;font:16px/1.5 system-ui}button{display:block;width:210px;height:56px;margin:28px 0;background:#1761c0;color:white;border:0;font:600 18px system-ui;border-radius:10px}input{font:inherit}output{color:#127750}</style>',
    '<h1>智能标注 · 网页示例</h1><p>本地测试 · 点击次数 <output>0</output></p>',
    '<button id=target>添加项目</button><input placeholder=隐私字段 type=password autocomplete=off>',
    '<script src="'+path+'/button.js"></script></html>'
  ].join(''))
})
server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+path))
setTimeout(()=>server.close(),900000).unref()
