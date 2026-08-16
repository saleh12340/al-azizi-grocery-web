const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, 'alazi.db'));
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS suppliers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, stock REAL NOT NULL DEFAULT 0, min_stock REAL NOT NULL DEFAULT 0, unit TEXT NOT NULL DEFAULT 'قطعة', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL CHECK(type IN ('sale','purchase')), customer_id INTEGER, supplier_id INTEGER, total REAL NOT NULL DEFAULT 0, paid REAL NOT NULL DEFAULT 0, note TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE SET NULL, FOREIGN KEY(supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL);
CREATE TABLE IF NOT EXISTS invoice_items (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, product_id INTEGER, product_name TEXT NOT NULL, qty REAL NOT NULL, total REAL NOT NULL, FOREIGN KEY(invoice_id) REFERENCES invoices(id) ON DELETE CASCADE, FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE SET NULL);
CREATE TABLE IF NOT EXISTS customer_transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('invoice','payment','adjustment')), invoice_id INTEGER, amount REAL NOT NULL, note TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE CASCADE, FOREIGN KEY(invoice_id) REFERENCES invoices(id) ON DELETE SET NULL);
CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, amount REAL NOT NULL, note TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
`);
const defaults = {shop_name:'بقالة العزي للمواد الغذائية', shop_phone:'776425052'};
for (const [k,v] of Object.entries(defaults)) db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)').run(k,v);

app.use(express.json({limit:'2mb'}));
app.use(express.static(path.join(__dirname, 'public')));

function allSettings(){ return Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(x=>[x.key,x.value])); }
function dateWhere(from,to,field='created_at'){
  const p=[]; let w='';
  if(from){w+=` AND ${field} >= ?`;p.push(from+' 00:00:00')}
  if(to){w+=` AND ${field} <= ?`;p.push(to+' 23:59:59')}
  return {w,p};
}
function customerBalance(id){
  const row=db.prepare(`SELECT COALESCE(SUM(CASE WHEN kind='invoice' THEN amount WHEN kind='payment' THEN -amount ELSE amount END),0) balance FROM customer_transactions WHERE customer_id=?`).get(id);
  return Number(row.balance||0);
}
function saveProduct(name, qtyDelta=0){
  const n=String(name||'').trim(); if(!n) return null;
  let p=db.prepare('SELECT * FROM products WHERE name=? COLLATE NOCASE').get(n);
  if(!p){ const r=db.prepare('INSERT INTO products(name,stock) VALUES(?,?)').run(n,qtyDelta); return db.prepare('SELECT * FROM products WHERE id=?').get(r.lastInsertRowid); }
  if(qtyDelta){db.prepare('UPDATE products SET stock=stock+? WHERE id=?').run(qtyDelta,p.id);}
  return db.prepare('SELECT * FROM products WHERE id=?').get(p.id);
}

app.get('/api/settings',(req,res)=>res.json(allSettings()));
app.put('/api/settings',(req,res)=>{const s=req.body||{}; for(const k of ['shop_name','shop_phone']) if(s[k]!=null) db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,String(s[k])); res.json(allSettings())});

app.get('/api/products',(req,res)=>res.json(db.prepare('SELECT * FROM products ORDER BY name').all()));
app.post('/api/products',(req,res)=>{try{const {name,stock=0,min_stock=0,unit='قطعة'}=req.body; if(!name) return res.status(400).json({error:'اسم الصنف مطلوب'}); const r=db.prepare('INSERT INTO products(name,stock,min_stock,unit) VALUES(?,?,?,?)').run(name,Number(stock),Number(min_stock),unit); res.json(db.prepare('SELECT * FROM products WHERE id=?').get(r.lastInsertRowid))}catch(e){res.status(400).json({error:'الصنف موجود مسبقاً'})}});
app.put('/api/products/:id',(req,res)=>{const {name,stock,min_stock,unit}=req.body; db.prepare('UPDATE products SET name=COALESCE(?,name),stock=COALESCE(?,stock),min_stock=COALESCE(?,min_stock),unit=COALESCE(?,unit) WHERE id=?').run(name,stock,min_stock,unit,req.params.id);res.json(db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id))});
app.delete('/api/products/:id',(req,res)=>{db.prepare('DELETE FROM products WHERE id=?').run(req.params.id);res.json({ok:true})});

app.get('/api/customers',(req,res)=>res.json(db.prepare('SELECT c.*, COALESCE((SELECT SUM(CASE WHEN kind=\'invoice\' THEN amount WHEN kind=\'payment\' THEN -amount ELSE amount END) FROM customer_transactions t WHERE t.customer_id=c.id),0) balance FROM customers c ORDER BY c.name').all()));
app.post('/api/customers',(req,res)=>{const {name,phone=''}=req.body;if(!name)return res.status(400).json({error:'اسم العميل مطلوب'});const r=db.prepare('INSERT INTO customers(name,phone) VALUES(?,?)').run(name,phone);res.json(db.prepare('SELECT * FROM customers WHERE id=?').get(r.lastInsertRowid))});
app.put('/api/customers/:id',(req,res)=>{db.prepare('UPDATE customers SET name=COALESCE(?,name),phone=COALESCE(?,phone) WHERE id=?').run(req.body.name,req.body.phone,req.params.id);res.json({ok:true})});
app.delete('/api/customers/:id',(req,res)=>{db.prepare('DELETE FROM customers WHERE id=?').run(req.params.id);res.json({ok:true})});
app.get('/api/customers/:id/statement',(req,res)=>{const {w,p}=dateWhere(req.query.from,req.query.to); const rows=db.prepare(`SELECT t.*, i.id invoice_no FROM customer_transactions t LEFT JOIN invoices i ON i.id=t.invoice_id WHERE t.customer_id=? ${w} ORDER BY t.created_at DESC`).all(req.params.id,...p); res.json({customer:db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id),balance:customerBalance(req.params.id),transactions:rows})});
app.post('/api/customers/:id/payments',(req,res)=>{const amount=Number(req.body.amount);if(!(amount>0))return res.status(400).json({error:'المبلغ غير صحيح'});db.prepare('INSERT INTO customer_transactions(customer_id,kind,amount,note) VALUES(?,?,?,?)').run(req.params.id,'payment',amount,req.body.note||'دفعة');res.json({balance:customerBalance(req.params.id)})});
app.delete('/api/customer-transactions/:id',(req,res)=>{db.prepare('DELETE FROM customer_transactions WHERE id=?').run(req.params.id);res.json({ok:true})});

app.get('/api/suppliers',(req,res)=>res.json(db.prepare('SELECT * FROM suppliers ORDER BY name').all()));
app.post('/api/suppliers',(req,res)=>{const {name,phone=''}=req.body;if(!name)return res.status(400).json({error:'اسم المورد مطلوب'});const r=db.prepare('INSERT INTO suppliers(name,phone) VALUES(?,?)').run(name,phone);res.json(db.prepare('SELECT * FROM suppliers WHERE id=?').get(r.lastInsertRowid))});
app.put('/api/suppliers/:id',(req,res)=>{db.prepare('UPDATE suppliers SET name=COALESCE(?,name),phone=COALESCE(?,phone) WHERE id=?').run(req.body.name,req.body.phone,req.params.id);res.json({ok:true})});
app.delete('/api/suppliers/:id',(req,res)=>{db.prepare('DELETE FROM suppliers WHERE id=?').run(req.params.id);res.json({ok:true})});

const invoiceTx=db.transaction((body)=>{
  const type=body.type==='purchase'?'purchase':'sale';
  const items=(body.items||[]).filter(x=>String(x.product_name||'').trim() && Number(x.qty)>0 && Number(x.total)>=0).map(x=>({name:String(x.product_name).trim(),qty:Number(x.qty),total:Number(x.total)}));
  if(!items.length) throw new Error('أضف صنفاً واحداً على الأقل');
  const total=items.reduce((a,b)=>a+b.total,0), paid=Number(body.paid||0);
  const r=db.prepare('INSERT INTO invoices(type,customer_id,supplier_id,total,paid,note) VALUES(?,?,?,?,?,?)').run(type,body.customer_id||null,body.supplier_id||null,total,paid,body.note||'');
  for(const it of items){const p=saveProduct(it.name,0); db.prepare('INSERT INTO invoice_items(invoice_id,product_id,product_name,qty,total) VALUES(?,?,?,?,?)').run(r.lastInsertRowid,p.id,it.name,it.qty,it.total); db.prepare('UPDATE products SET stock=stock+? WHERE id=?').run(type==='purchase'?it.qty:-it.qty,p.id);}
  if(type==='sale' && body.customer_id && total>0) db.prepare('INSERT INTO customer_transactions(customer_id,kind,invoice_id,amount,note) VALUES(?,?,?,?,?)').run(body.customer_id,'invoice',r.lastInsertRowid,total,'فاتورة مبيعات');
  return r.lastInsertRowid;
});
app.get('/api/invoices',(req,res)=>{const type=req.query.type==='purchase'?'purchase':'sale'; const q=req.query.q||''; const rows=db.prepare(`SELECT i.*, c.name customer_name, s.name supplier_name FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id LEFT JOIN suppliers s ON s.id=i.supplier_id WHERE i.type=? AND (CAST(i.id AS TEXT) LIKE ? OR COALESCE(c.name,'') LIKE ? OR COALESCE(s.name,'') LIKE ?) ORDER BY i.id DESC`).all(type,'%'+q+'%','%'+q+'%','%'+q+'%');res.json(rows)});
app.get('/api/invoices/:id',(req,res)=>{const i=db.prepare('SELECT i.*,c.name customer_name,c.phone customer_phone,s.name supplier_name FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id LEFT JOIN suppliers s ON s.id=i.supplier_id WHERE i.id=?').get(req.params.id);if(!i)return res.status(404).json({error:'الفاتورة غير موجودة'});i.items=db.prepare('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY id').all(req.params.id);res.json(i)});
app.post('/api/invoices',(req,res)=>{try{const id=invoiceTx(req.body);res.json({id})}catch(e){res.status(400).json({error:e.message})}});
app.delete('/api/invoices/:id',(req,res)=>{const i=db.prepare('SELECT * FROM invoices WHERE id=?').get(req.params.id);if(!i)return res.status(404).json({error:'غير موجود'});const items=db.prepare('SELECT * FROM invoice_items WHERE invoice_id=?').all(i.id);const tx=db.transaction(()=>{for(const it of items)db.prepare('UPDATE products SET stock=stock+? WHERE id=?').run(i.type==='purchase'? -it.qty:it.qty,it.product_id);db.prepare('DELETE FROM customer_transactions WHERE invoice_id=?').run(i.id);db.prepare('DELETE FROM invoices WHERE id=?').run(i.id)});tx();res.json({ok:true})});

app.get('/api/expenses',(req,res)=>res.json(db.prepare('SELECT * FROM expenses ORDER BY id DESC').all()));
app.post('/api/expenses',(req,res)=>{const r=db.prepare('INSERT INTO expenses(title,amount,note) VALUES(?,?,?)').run(req.body.title,Number(req.body.amount),req.body.note||'');res.json({id:r.lastInsertRowid})});
app.delete('/api/expenses/:id',(req,res)=>{db.prepare('DELETE FROM expenses WHERE id=?').run(req.params.id);res.json({ok:true})});

app.get('/api/reports',(req,res)=>{const {w,p}=dateWhere(req.query.from,req.query.to,'created_at'); const sales=db.prepare(`SELECT COALESCE(SUM(total),0) total,COUNT(*) count FROM invoices WHERE type='sale' ${w}`).get(...p); const purchases=db.prepare(`SELECT COALESCE(SUM(total),0) total,COUNT(*) count FROM invoices WHERE type='purchase' ${w}`).get(...p); const expenses=db.prepare(`SELECT COALESCE(SUM(amount),0) total,COUNT(*) count FROM expenses WHERE 1 ${w}`).get(...p); const paid=db.prepare(`SELECT COALESCE(SUM(paid),0) total FROM invoices WHERE type='sale' ${w}`).get(...p); res.json({sales,purchases,expenses,paid,net:Number(sales.total)-Number(purchases.total)-Number(expenses.total), lowStock:db.prepare('SELECT * FROM products WHERE stock<=min_stock ORDER BY stock ASC').all()})});

app.get('/api/dashboard',(req,res)=>{const today=new Date().toISOString().slice(0,10);const r=app._router; const sales=db.prepare("SELECT COALESCE(SUM(total),0) total FROM invoices WHERE type='sale' AND date(created_at)=date(?)").get(today);const purchases=db.prepare("SELECT COALESCE(SUM(total),0) total FROM invoices WHERE type='purchase' AND date(created_at)=date(?)").get(today);const customers=db.prepare('SELECT COUNT(*) c FROM customers').get().c;const low=db.prepare('SELECT COUNT(*) c FROM products WHERE stock<=min_stock').get().c;res.json({sales:sales.total,purchases:purchases.total,customers,lowStock:low})});

app.get('/{*splat}',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`Alazi Grocery running on port ${PORT}`));
