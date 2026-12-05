const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const db = require('./database/db');
const { verifyPassword, hashPassword } = require('./src/auth');
const SQLiteSessionStore = require('./src/sqlite-session-store');

const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^SESSION_SECRET=(.+)$/);
    if (m) process.env.SESSION_SECRET = m[1].trim();
  }
}
if (!process.env.SESSION_SECRET) throw new Error('SESSION_SECRET is missing');

const app = express();
const PORT = Number(process.env.PORT || 3000);
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
const store = new SQLiteSessionStore(db);
app.use(session({
  name: 'medicine.sid', secret: process.env.SESSION_SECRET, store,
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: false, maxAge: 86400000 }
}));
setInterval(() => store.cleanup(), 3600000).unref();
app.use(express.static(path.join(__dirname, 'public')));

const roles = {
  manager: ['manager', 'sales', 'store'],
  sales: ['sales'],
  store: ['store']
};
function auth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ success:false, message:'يرجى تسجيل الدخول' });
  next();
}
function allow(...allowed) {
  return (req, res, next) => {
    if (!req.session.user) return res.status(401).json({success:false,message:'يرجى تسجيل الدخول'});
    if (!allowed.includes(req.session.user.role)) return res.status(403).json({success:false,message:'ليس لديك صلاحية لهذه العملية'});
    next();
  };
}
function number(v, label, min=0) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min) throw new Error(`قيمة ${label} غير صحيحة`);
  return n;
}
function str(v, label, max=200) {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max) throw new Error(`${label} مطلوب`);
  return v.trim();
}
function nextCode(prefix, table, col) {
  const row = db.prepare(`SELECT ${col} AS value FROM ${table} WHERE ${col} LIKE ? ORDER BY id DESC LIMIT 1`).get(prefix + '%');
  const last = row ? Number(String(row.value).slice(prefix.length)) : 0;
  return prefix + String(last + 1).padStart(6, '0');
}
function audit(userId, action, type, id, details='') {
  db.prepare(`INSERT INTO audit_logs(user_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)`)
    .run(userId, action, type, id || null, details);
}
function errorHandler(err, req, res, next) {
  console.error('Server error:', err.stack || err.message);
  if (res.headersSent) return next(err);
  res.status(400).json({success:false,message:err.message || 'حدث خطأ في الخادم'});
}

app.get('/health', (req,res)=>res.json({success:true,message:'Medicine Server is running',database:'connected'}));
app.post('/api/login', async (req,res,next)=>{
  try {
    const {username,password}=req.body||{};
    if(typeof username!=='string'||typeof password!=='string'||!username.trim()||!password)
      return res.status(400).json({success:false,message:'أدخل اسم المستخدم وكلمة المرور'});
    const user=db.prepare('SELECT id,username,password_hash,full_name,role,active FROM users WHERE username=?').get(username.trim());
    if(!user||user.active!==1||!(await verifyPassword(password,user.password_hash)))
      return res.status(401).json({success:false,message:'اسم المستخدم أو كلمة المرور غير صحيحة'});
    req.session.regenerate(err=>{
      if(err)return next(err);
      req.session.user={id:user.id,username:user.username,full_name:user.full_name,role:user.role};
      req.session.save(err=>{
        if(err)return next(err);
        res.json({success:true,user:req.session.user});
      });
    });
  } catch(e){next(e);}
});
app.get('/api/me',(req,res)=>{
  if(!req.session.user)return res.status(401).json({success:false,message:'غير مسجل الدخول'});
  res.json({success:true,user:req.session.user});
});
app.post('/api/logout',(req,res,next)=>{
  req.session.destroy(err=>{
    if(err)return next(err);
    res.clearCookie('medicine.sid',{httpOnly:true,sameSite:'lax',secure:false});
    res.json({success:true});
  });
});

/* Medicines */
app.get('/api/medicines',auth,(req,res)=>{
  const rows=db.prepare(`SELECT id,code,name,generic_name,category,unit,purchase_price,sale_price,quantity,reorder_level,active,updated_at
    FROM medicines WHERE active=1 ORDER BY name`).all();
  res.json({success:true,medicines:rows});
});
app.post('/api/medicines',allow('manager','store'),(req,res)=>{
  const b=req.body||{};
  const code=b.code&&String(b.code).trim() ? str(String(b.code),'الكود',50) : nextCode('MED-', 'medicines','code');
  const name=str(b.name,'اسم الدواء');
  const unit=b.unit?str(b.unit,'الوحدة',40):'علبة';
  const purchase=number(b.purchase_price||0,'سعر الشراء');
  const sale=number(b.sale_price||0,'سعر البيع');
  const qty=number(b.quantity||0,'الكمية');
  const reorder=number(b.reorder_level||0,'حد التنبيه');
  const result=db.prepare(`INSERT INTO medicines(code,name,generic_name,category,unit,purchase_price,sale_price,quantity,reorder_level)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(code,name,b.generic_name||null,b.category||null,unit,purchase,sale,qty,reorder);
  const id=Number(result.lastInsertRowid);
  if(qty>0)db.prepare(`INSERT INTO inventory_movements(medicine_id,movement_type,quantity_change,notes,created_by)
    VALUES(?,'opening',?,'رصيد افتتاحي',?)`).run(id,qty,req.session.user.id);
  audit(req.session.user.id,'create','medicine',id,name);
  res.json({success:true,id,code});
});
app.put('/api/medicines/:id',allow('manager','store'),(req,res)=>{
  const id=number(req.params.id,'رقم الدواء',1), b=req.body||{};
  const old=db.prepare('SELECT * FROM medicines WHERE id=? AND active=1').get(id);
  if(!old)throw new Error('الصنف غير موجود');
  db.prepare(`UPDATE medicines SET code=?,name=?,generic_name=?,category=?,unit=?,purchase_price=?,sale_price=?,reorder_level=?,updated_at=datetime('now') WHERE id=?`)
    .run(str(b.code||old.code,'الكود',50),str(b.name||old.name,'اسم الدواء'),
      b.generic_name??old.generic_name,b.category??old.category,b.unit||old.unit,
      number(b.purchase_price??old.purchase_price,'سعر الشراء'),
      number(b.sale_price??old.sale_price,'سعر البيع'),
      number(b.reorder_level??old.reorder_level,'حد التنبيه'),id);
  audit(req.session.user.id,'update','medicine',id,old.name);
  res.json({success:true});
});
app.delete('/api/medicines/:id',allow('manager','store'),(req,res)=>{
  const id=number(req.params.id,'رقم الدواء',1);
  db.prepare(`UPDATE medicines SET active=0,updated_at=datetime('now') WHERE id=?`).run(id);
  audit(req.session.user.id,'archive','medicine',id);
  res.json({success:true});
});

/* Suppliers */
app.get('/api/suppliers',allow('manager','store'),(req,res)=>{
  res.json({success:true,suppliers:db.prepare('SELECT * FROM suppliers ORDER BY name').all()});
});
app.post('/api/suppliers',allow('manager','store'),(req,res)=>{
  const b=req.body||{};
  const r=db.prepare('INSERT INTO suppliers(name,phone,address,notes) VALUES(?,?,?,?)')
    .run(str(b.name,'اسم المورد'),b.phone||null,b.address||null,b.notes||null);
  audit(req.session.user.id,'create','supplier',Number(r.lastInsertRowid),b.name);
  res.json({success:true,id:Number(r.lastInsertRowid)});
});

/* Sales */
app.get('/api/sales',allow('manager','sales'),(req,res)=>{
  const sales=db.prepare(`SELECT s.*,u.full_name AS seller FROM sales s JOIN users u ON u.id=s.user_id ORDER BY s.id DESC LIMIT 200`).all();
  res.json({success:true,sales});
});
app.post('/api/sales',allow('manager','sales'),(req,res)=>{
  const b=req.body||{};
  if(!Array.isArray(b.items)||!b.items.length)throw new Error('أضف صنفاً واحداً على الأقل');
  const discount=number(b.discount||0,'الخصم');
  const items=b.items.map(x=>{
    const med=db.prepare('SELECT * FROM medicines WHERE id=? AND active=1').get(number(x.medicine_id,'الصنف',1));
    if(!med)throw new Error('أحد الأصناف غير موجود');
    const qty=number(x.quantity,'الكمية',1);
    if(!Number.isInteger(qty))throw new Error('الكمية يجب أن تكون عدداً صحيحاً');
    if(med.quantity<qty)throw new Error(`الكمية غير كافية للصنف: ${med.name}`);
    const price=number(x.unit_price??med.sale_price,'السعر');
    return {med,qty,price,total:qty*price};
  });
  const total=items.reduce((a,x)=>a+x.total,0);
  if(discount>total)throw new Error('الخصم أكبر من إجمالي الفاتورة');
  const net=total-discount;
  db.exec('BEGIN IMMEDIATE');
  try{
    const invoice=nextCode('INV-','sales','invoice_no');
    const sale=db.prepare(`INSERT INTO sales(invoice_no,user_id,total,discount,net_total) VALUES(?,?,?,?,?)`)
      .run(invoice,req.session.user.id,total,discount,net);
    const saleId=Number(sale.lastInsertRowid);
    for(const x of items){
      db.prepare(`INSERT INTO sale_items(sale_id,medicine_id,medicine_code,medicine_name,quantity,unit_price,line_total) VALUES(?,?,?,?,?,?,?)`)
        .run(saleId,x.med.id,x.med.code,x.med.name,x.qty,x.price,x.total);
      db.prepare("UPDATE medicines SET quantity=quantity-?,updated_at=datetime('now') WHERE id=?").run(x.qty,x.med.id);
      db.prepare(`INSERT INTO inventory_movements(medicine_id,movement_type,reference_type,reference_id,quantity_change,notes,created_by)
        VALUES(?,'sale','sale',?,?,?,?)`).run(x.med.id,saleId,-x.qty,invoice,req.session.user.id);
    }
    audit(req.session.user.id,'create','sale',saleId,invoice);
    db.exec('COMMIT');
    res.json({success:true,invoice_no:invoice,total,discount,net_total:net});
  }catch(e){db.exec('ROLLBACK');throw e;}
});

/* Purchase requests */
app.get('/api/purchase-requests',allow('manager','store'),(req,res)=>{
  const requests=db.prepare(`SELECT p.*,u.full_name AS requester,au.full_name AS approver
    FROM purchase_requests p JOIN users u ON u.id=p.created_by LEFT JOIN users au ON au.id=p.approved_by ORDER BY p.id DESC`).all();
  for(const r of requests)r.items=db.prepare(`SELECT pri.*,m.name,m.code,m.unit FROM purchase_request_items pri JOIN medicines m ON m.id=pri.medicine_id WHERE pri.request_id=?`).all(r.id);
  res.json({success:true,requests});
});
app.post('/api/purchase-requests',allow('manager','store'),(req,res)=>{
  const b=req.body||{};
  if(!Array.isArray(b.items)||!b.items.length)throw new Error('أضف أصناف طلب الشراء');
  const requestNo=nextCode('PR-','purchase_requests','request_no');
  db.exec('BEGIN IMMEDIATE');
  try{
    const r=db.prepare('INSERT INTO purchase_requests(request_no,created_by,notes) VALUES(?,?,?)')
      .run(requestNo,req.session.user.id,b.notes||null);
    const id=Number(r.lastInsertRowid);
    for(const x of b.items){
      db.prepare('INSERT INTO purchase_request_items(request_id,medicine_id,quantity) VALUES(?,?,?)')
        .run(id,number(x.medicine_id,'الصنف',1),number(x.quantity,'الكمية',1));
    }
    audit(req.session.user.id,'create','purchase_request',id,requestNo);
    db.exec('COMMIT');
    res.json({success:true,request_no:requestNo});
  }catch(e){db.exec('ROLLBACK');throw e;}
});
app.post('/api/purchase-requests/:id/decision',allow('manager'),(req,res)=>{
  const id=number(req.params.id,'الطلب',1), status=req.body?.status;
  if(!['approved','rejected'].includes(status))throw new Error('قرار غير صالح');
  const request=db.prepare('SELECT * FROM purchase_requests WHERE id=?').get(id);
  if(!request||request.status!=='pending')throw new Error('الطلب غير موجود أو تمت معالجته');
  if(status==='approved'){
    const items=db.prepare('SELECT id,quantity FROM purchase_request_items WHERE request_id=?').all(id);
    for(const item of items){
      const approved=number(req.body?.quantities?.[item.id]??item.quantity,'الكمية المعتمدة');
      if(!Number.isInteger(approved))throw new Error('الكمية المعتمدة يجب أن تكون صحيحة');
      db.prepare('UPDATE purchase_request_items SET approved_quantity=? WHERE id=?').run(approved,item.id);
    }
  }
  db.prepare(`UPDATE purchase_requests SET status=?,approved_by=?,approved_at=datetime('now') WHERE id=?`)
    .run(status,req.session.user.id,id);
  audit(req.session.user.id,status,'purchase_request',id);
  res.json({success:true});
});
app.post('/api/purchase-requests/:id/receive',allow('manager','store'),(req,res)=>{
  const id=number(req.params.id,'الطلب',1), b=req.body||{};
  const request=db.prepare('SELECT * FROM purchase_requests WHERE id=?').get(id);
  if(!request||!['approved','partial'].includes(request.status))throw new Error('يجب اعتماد الطلب أولاً');
  const lines=db.prepare(`SELECT pri.*,m.name,m.purchase_price FROM purchase_request_items pri JOIN medicines m ON m.id=pri.medicine_id WHERE pri.request_id=?`).all(id);
  const received=(b.items||[]).map(x=>({id:number(x.item_id,'بند الطلب',1),qty:number(x.quantity,'المستلم',0)}));
  if(!received.length)throw new Error('أدخل الكميات المستلمة');
  const supplierId=b.supplier_id?number(b.supplier_id,'المورد',1):null;
  db.exec('BEGIN IMMEDIATE');
  try{
    const purchaseNo=nextCode('PUR-','purchases','purchase_no');
    const p=db.prepare('INSERT INTO purchases(purchase_no,request_id,supplier_id,received_by,total,notes) VALUES(?,?,?,?,0,?)')
      .run(purchaseNo,id,supplierId,req.session.user.id,b.notes||null);
    const purchaseId=Number(p.lastInsertRowid);
    let total=0;
    for(const rec of received){
      const line=lines.find(x=>x.id===rec.id);
      if(!line)throw new Error('بند غير تابع لهذا الطلب');
      const already=db.prepare(`SELECT COALESCE(SUM(pi.quantity),0) AS qty FROM purchase_items pi JOIN purchases pu ON pu.id=pi.purchase_id WHERE pu.request_id=? AND pi.medicine_id=?`).get(id,line.medicine_id).qty;
      const remaining=Math.max(0,line.approved_quantity-already);
      if(rec.qty>remaining)throw new Error(`الكمية المستلمة تتجاوز المعتمدة للصنف ${line.name}`);
      if(rec.qty===0)continue;
      const cost=number(b.costs?.[line.medicine_id]??line.purchase_price,'سعر الشراء');
      const lineTotal=rec.qty*cost; total+=lineTotal;
      db.prepare('INSERT INTO purchase_items(purchase_id,medicine_id,quantity,unit_cost,line_total) VALUES(?,?,?,?,?)')
        .run(purchaseId,line.medicine_id,rec.qty,cost,lineTotal);
      db.prepare("UPDATE medicines SET quantity=quantity+?,purchase_price=?,updated_at=datetime('now') WHERE id=?")
        .run(rec.qty,cost,line.medicine_id);
      db.prepare(`INSERT INTO inventory_movements(medicine_id,movement_type,reference_type,reference_id,quantity_change,notes,created_by)
        VALUES(?,'purchase','purchase',?,?,?,?)`).run(line.medicine_id,purchaseId,rec.qty,purchaseNo,req.session.user.id);
    }
    if(total===0)throw new Error('لا توجد كمية مستلمة');
    db.prepare('UPDATE purchases SET total=? WHERE id=?').run(total,purchaseId);
    const remaining=db.prepare(`SELECT COUNT(*) AS n FROM purchase_request_items pri WHERE pri.request_id=? AND
      pri.approved_quantity > (SELECT COALESCE(SUM(pi.quantity),0) FROM purchase_items pi JOIN purchases pu ON pu.id=pi.purchase_id WHERE pu.request_id=? AND pi.medicine_id=pri.medicine_id)`).get(id,id).n;
    db.prepare('UPDATE purchase_requests SET status=? WHERE id=?').run(remaining?'partial':'received',id);
    audit(req.session.user.id,'receive','purchase',purchaseId,purchaseNo);
    db.exec('COMMIT');
    res.json({success:true,purchase_no:purchaseNo,total});
  }catch(e){db.exec('ROLLBACK');throw e;}
});

/* Inventory and reporting */
app.get('/api/movements',allow('manager','store'),(req,res)=>{
  const rows=db.prepare(`SELECT im.*,m.name,m.code,u.full_name FROM inventory_movements im
    JOIN medicines m ON m.id=im.medicine_id LEFT JOIN users u ON u.id=im.created_by ORDER BY im.id DESC LIMIT 300`).all();
  res.json({success:true,movements:rows});
});
app.post('/api/inventory/adjust',allow('manager','store'),(req,res)=>{
  const id=number(req.body?.medicine_id,'الصنف',1), delta=Number(req.body?.quantity_change);
  if(!Number.isInteger(delta)||delta===0)throw new Error('أدخل فرق كمية صحيحاً غير صفري');
  db.exec('BEGIN IMMEDIATE');
  try{
    const med=db.prepare('SELECT * FROM medicines WHERE id=? AND active=1').get(id);
    if(!med)throw new Error('الصنف غير موجود');
    if(med.quantity+delta<0)throw new Error('لا يمكن أن يصبح المخزون سالباً');
    db.prepare("UPDATE medicines SET quantity=quantity+?,updated_at=datetime('now') WHERE id=?").run(delta,id);
    db.prepare(`INSERT INTO inventory_movements(medicine_id,movement_type,quantity_change,notes,created_by)
      VALUES(?,'adjustment',?,?,?)`).run(id,delta,req.body.notes||'تسوية مخزون',req.session.user.id);
    audit(req.session.user.id,'adjust','inventory',id,String(delta));
    db.exec('COMMIT');
    res.json({success:true});
  }catch(e){db.exec('ROLLBACK');throw e;}
});
app.get('/api/reports',allow('manager'),(req,res)=>{
  const totals={
    medicines:db.prepare('SELECT COUNT(*) n FROM medicines WHERE active=1').get().n,
    low_stock:db.prepare('SELECT COUNT(*) n FROM medicines WHERE active=1 AND quantity<=reorder_level').get().n,
    stock_value:db.prepare('SELECT COALESCE(SUM(quantity*purchase_price),0) n FROM medicines WHERE active=1').get().n,
    sales_today:db.prepare(`SELECT COALESCE(SUM(net_total),0) n FROM sales WHERE status='completed' AND date(created_at)=date('now','localtime')`).get().n,
    purchases_total:db.prepare('SELECT COALESCE(SUM(total),0) n FROM purchases').get().n,
    pending_requests:db.prepare("SELECT COUNT(*) n FROM purchase_requests WHERE status='pending'").get().n
  };
  const low=db.prepare('SELECT id,code,name,quantity,reorder_level FROM medicines WHERE active=1 AND quantity<=reorder_level ORDER BY quantity').all();
  res.json({success:true,totals,low_stock:low});
});
app.get('/api/users',allow('manager'),(req,res)=>{
  res.json({success:true,users:db.prepare('SELECT id,username,full_name,role,active,created_at FROM users ORDER BY id').all()});
});
app.post('/api/users',allow('manager'),async(req,res,next)=>{
  try{
    const b=req.body||{}, username=str(b.username,'اسم المستخدم',60), password=str(b.password,'كلمة المرور',200);
    if(password.length<4)throw new Error('كلمة المرور يجب ألا تقل عن 4 أحرف');
    if(!['manager','sales','store'].includes(b.role))throw new Error('الدور غير صحيح');
    const hash=await hashPassword(password);
    const r=db.prepare('INSERT INTO users(username,password_hash,full_name,role) VALUES(?,?,?,?)')
      .run(username,hash,str(b.full_name,'الاسم'),b.role);
    audit(req.session.user.id,'create','user',Number(r.lastInsertRowid),username);
    res.json({success:true});
  }catch(e){next(e);}
});
app.post('/api/demo',allow('manager'),(req,res)=>{
  const count=db.prepare('SELECT COUNT(*) n FROM medicines').get().n;
  if(count>0)return res.json({success:true,message:'توجد أصناف بالفعل؛ لم تتم إضافة بيانات تجريبية مكررة'});
  const samples=[
    ['MED-000001','باراسيتامول 500 ملجم','أقراص','علبة',800,1200,40,8],
    ['MED-000002','أموكسيسيلين 500 ملجم','مضاد حيوي','علبة',1800,2500,18,5],
    ['MED-000003','فيتامين C','فيتامينات','علبة',600,950,4,6],
    ['MED-000004','محلول ملحي','مستلزمات','زجاجة',300,500,25,5]
  ];
  db.exec('BEGIN IMMEDIATE');
  try{
    for(const x of samples){
      const r=db.prepare(`INSERT INTO medicines(code,name,category,unit,purchase_price,sale_price,quantity,reorder_level)
        VALUES(?,?,?,?,?,?,?,?)`).run(...x);
      if(x[6]>0)db.prepare(`INSERT INTO inventory_movements(medicine_id,movement_type,quantity_change,notes,created_by)
        VALUES(?,'opening',?,'بيانات تجريبية',?)`).run(Number(r.lastInsertRowid),x[6],req.session.user.id);
    }
    db.prepare('INSERT INTO suppliers(name,phone,address) VALUES(?,?,?)').run('مورد تجريبي','000000000','');
    audit(req.session.user.id,'seed_demo','system',null,'sample data');
    db.exec('COMMIT');
    res.json({success:true,message:'تمت إضافة أصناف ومورد تجريبي'});
  }catch(e){db.exec('ROLLBACK');throw e;}
});

app.use((req,res)=>res.status(404).json({success:false,message:'المسار غير موجود'}));
app.use(errorHandler);
http.createServer(app).listen(PORT,'0.0.0.0',()=>console.log(`Medicine Server running on port ${PORT}`));
