from pathlib import Path
import json
import math
import re
from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE, MSO_CONNECTOR

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'output/finsight-defense'
OUT.mkdir(parents=True, exist_ok=True)
(OUT / 'previews').mkdir(exist_ok=True)
P = Presentation()
P.slide_width, P.slide_height = Inches(13.333333), Inches(7.5)
W, H, SCALE = 1600, 900, 120
CREAM, GREEN, INK, MUTED, MINT, AMBER, WHITE, LINE = (
    'FAF8F0', '104E43', '17362F', '52685F', 'E6EEE7', 'D4A14B', 'FFFFFF', 'CFDAD1')
slides, current, preview = [], None, None
font_dir = Path('C:/Windows/Fonts')

def font(size, bold=False):
    return ImageFont.truetype(str(font_dir / ('arialbd.ttf' if bold else 'arial.ttf')), round(size*SCALE/72))

def rgb(c):
    return RGBColor.from_string(c)

def box(x,y,w,h,fill=WHITE,line=None,radius=False):
    sh=current.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE if radius else MSO_SHAPE.RECTANGLE,
                                Inches(x), Inches(y), Inches(w), Inches(h))
    sh.fill.solid(); sh.fill.fore_color.rgb=rgb(fill)
    sh.line.fill.background() if not line else None
    if line: sh.line.color.rgb=rgb(line); sh.line.width=Pt(.7)
    d=ImageDraw.Draw(preview)
    d.rectangle((round(x*SCALE),round(y*SCALE),round((x+w)*SCALE),round((y+h)*SCALE)),fill='#'+fill,outline='#'+line if line else None)
    return sh

def wrap(text,w,size,bold=False):
    f=font(size,bold); result=[]
    for paragraph in text.split('\n'):
        words=paragraph.split(); line=''
        for word in words:
            trial=(line+' '+word).strip()
            if f.getlength(trial)>w*SCALE and line:
                result.append(line); line=word
            else: line=trial
        result.append(line)
    return result

def text(x,y,w,h,value,size=20,color=INK,bold=False,spacing=1.18):
    lines=wrap(value,w,size,bold)
    needed=len(lines)*size/72*spacing
    if needed>h+.04: raise ValueError(f'Text exceeds box ({needed:.2f}>{h}): {value[:75]}')
    sh=current.shapes.add_textbox(Inches(x),Inches(y),Inches(w), Inches(h))
    tf=sh.text_frame; tf.clear(); tf.word_wrap=False
    tf.margin_left=tf.margin_right=tf.margin_top=tf.margin_bottom=0
    for i,line in enumerate(lines):
        p=tf.paragraphs[0] if i==0 else tf.add_paragraph()
        p.text=line; p.font.name='Arial'; p.font.size=Pt(size)
        p.font.bold=bold; p.font.color.rgb=rgb(color)
        p.line_spacing=Pt(size*spacing); p.space_after=Pt(0)
    draw=ImageDraw.Draw(preview)
    for i,line in enumerate(lines):
        draw.text((round(x*SCALE),round((y+i*size/72*spacing)*SCALE)),line,font=font(size,bold),fill='#'+color,anchor='lt')
    slides[-1]['text'].append(value)
    return sh

def line(x1,y1,x2,y2,color=LINE,width=1.4):
    sh=current.shapes.add_connector(MSO_CONNECTOR.STRAIGHT,Inches(x1), Inches(y1), Inches(x2), Inches(y2))
    sh.line.color.rgb=rgb(color); sh.line.width=Pt(width)
    ImageDraw.Draw(preview).line((x1*SCALE,y1*SCALE,x2*SCALE,y2*SCALE),fill='#'+color,width=max(1,round(width*SCALE/72)))

def picture(path,x,y,w,h):
    im=Image.open(path).convert('RGBA'); ratio=min(w*SCALE/im.width,h*SCALE/im.height)
    iw,ih=im.width*ratio/SCALE,im.height*ratio/SCALE
    xx,yy=x+(w-iw)/2,y+(h-ih)/2
    current.shapes.add_picture(str(path),Inches(xx), Inches(yy),width=Inches(iw),height=Inches(ih))
    im=im.resize((round(iw*SCALE),round(ih*SCALE)),Image.Resampling.LANCZOS)
    preview.paste(im,(round(xx*SCALE),round(yy*SCALE)),im)

def start(title,section,source,notes='',dark=False):
    global current,preview
    current=P.slides.add_slide(P.slide_layouts[6]); bg=GREEN if dark else CREAM
    current.background.fill.solid();current.background.fill.fore_color.rgb=rgb(bg)
    preview=Image.new('RGB',(W,H),'#'+bg)
    slides.append({'title':title,'section':section,'source':source,'text':[]})
    current.notes_slide.notes_text_frame.text=f'{notes}\n\nSource: {source}'
    fg=WHITE if dark else INK
    text(.55,.3,11,.25,section.upper(),10,MINT if dark else GREEN,True)
    text(.55,.79,12.2,1.05,title,31,fg,True)
    line(.55,7.04,12.78,7.04,MUTED if dark else LINE,.6)
    text(.55,7.16,9.7,.22,'FinSight  /  Oral defense  /  '+source,8.2,MINT if dark else MUTED)
    text(12.15,7.12,.6,.28,f'{len(slides):02}',11,MINT if dark else GREEN,True)

def finish():
    preview.save(OUT/'previews'/f'{len(slides):02}.png')

def bullets(items,x=.65,y=2.0,w=12,size=22,gap=.86):
    for i,item in enumerate(items):
        box(x,y+i*gap+.1,.06,.18,AMBER)
        text(x+.24,y+i*gap,w-.24,gap-.10,item,size)

def node(x,y,w,h,title,body='',dark=False):
    box(x,y,w,h,GREEN if dark else WHITE,LINE if not dark else None)
    text(x+.17,y+.15,w-.34,.62,title,17,WHITE if dark else GREEN,True)
    if body:
        top,fs=(.64,10) if h<1.3 else (.73,13)
        text(x+.17,y+top,w-.34,h-top-.07,body,fs,MINT if dark else MUTED)

# 1. Title with names/roles supplied by the user.
start('FinSight','University of Cebu • Banilad Campus','Manuscript title page',
      'The Project Manager introduces the group to the panel. The user supplied the roles in the order shown; no Project Manager identity was supplied. The concept/explainer video is intentionally omitted.',True)
text(.6,1.82,10.5,1.8,'An AI-Assisted Financial Monitoring Platform for Expense Analysis and Decision Support for Small Businesses',29,WHITE,True)
text(.62,3.72,10,.45,'Bachelor of Science in Information Technology  •  November 2026',14,MINT)
names=[('Jah Nissi N. Cataraja','Hustler'),('John Kurt M. Lilibios','Hipster'),('Jimz Warren M. Manliguez','Writer'),('Ken Messiah M. Romanggar','Hustler')]
for i,(name,role) in enumerate(names):
    xx=.62+i*3.13
    line(xx,4.67,xx+2.75,4.67,AMBER,2)
    text(xx,4.95,2.76,.85,name,17,WHITE,True)
    text(xx,5.93,2.76,.4,role,14,MINT)
text(.62,6.56,10,.25,'Adviser: Mr. Jecris G. Sabanal',12,MINT)
finish()

general='This study aimed to develop FinSight, an AI-assisted financial monitoring platform designed to support small business owners in managing financial records, monitoring business-related expenses, and understanding financial information for better decision awareness.'
objectives=[
'To gather data on the challenges encountered by small business owners in managing financial records, particularly in recording, organizing, and monitoring expense and sales reference records.',
'To develop a mechanism for data capture and automated recordkeeping of expense and sales records, and an AI-assisted expense analysis algorithm that analyzes historical and current expense data to identify spending patterns and unusual expense transactions.',
'To incorporate an AI-assisted decision support mechanism that generates actionable recommendations based on expense analysis, including expense reduction strategies and recommended sales targets to offset high expenditure.',
'To implement an interactive financial monitoring dashboard that presents expense summaries, spending trends, alerts, and AI-generated insights to support informed financial decision-making.']
start('Objectives of the study','Chapter 1','p. 4', 'Read the objectives in full. Wording is reproduced verbatim from the manuscript; only line breaks change.')
text(.65,1.94,2,.4,'General objective',14,GREEN,True)
text(.65,2.49,11.9,1.66,general,23)
line(.65,4.46,12.67,4.46)
text(.65,4.73,11.9,.35,'Specifically, this study pursued the following objectives:',15,MUTED)
text(.65,5.36,.6,.5,'01',24,GREEN,True)
text(1.43,5.36,11.05,1.37,objectives[0],21)
finish()
start('Specific objectives','Chapter 1','p. 4','Continue the objectives verbatim. Do not substitute the abbreviated chapter headings for these objective statements.')
for i,(yy,hh) in enumerate([(1.95,1.51),(3.78,1.29),(5.38,1.25)]):
    text(.65,yy,.6,.5,f'{i+2:02}',24,GREEN,True)
    text(1.43,yy,11.05,hh,objectives[i+1],20)
finish()

start('Scope of the project','Chapter 1','pp. 5–6','Elaborate orally on each term. Users are small business owners, particularly in Barangay Apas, Banilad, Cebu City. The current application has the owner role; administrator use cases in older passages do not describe an implemented application role.')
scope=[('Users & access','Small business owners\nWeb and Android applications\nSeparate business profiles'),('Data capture','Manual expense and sales entries\nReceipt scanning and confirmation\nCSV import and duplicate checking'),('Financial monitoring','Dashboard summaries and cashflow\nCategory distribution and review flags\nNotifications and alerts'),('Decision support','Expense behavior analysis\nSpending-impact assessment\nTarget-based recovery insight\nAsk FinSight explanations')]
for i,(title,body) in enumerate(scope):
    xx=.65+(i%2)*6.22; yy=1.98+(i//2)*2.4
    text(xx,yy,5.6,.45,title,22,GREEN,True)
    text(xx,yy+.63,5.6,1.57,body,19)
finish()
start('Limitations of the study','Chapter 1','pp. 5–6','Explain these limits orally. Outputs depend on owner-provided data. Sales references are not independently verified revenue. Push notifications are optional; in-app notifications are in scope. Monthly expenses follow the manuscript: last month’s recorded expenses once the owner marks that month complete, otherwise the owner’s own estimate. A large expense is advice to review; it no longer keeps the record out of the totals.')
bullets(['Internet connection required for full functionality; Android is the mobile evaluation scope.',
'Output quality depends on complete, correct and consistent user records.',
'OCR and AI output may require review, correction and clarification.',
'No tax, payroll, inventory, bank integration or point-of-sale operations.',
'No professional financial advice or guaranteed profitability.',
'Long-term business improvement and financial outcomes were not measured.'],size=19,gap=.78)
finish()

start('Functional decomposition','Chapter 3','pp. 57–59 • Figures 4.1–4.3','The eight modules contain 47 leaf functions. Explain how record entry connects to monitoring and analysis. A source-level review found connected implementations; this count is not a certification of every runtime journey.')
modules=[('01  Account management','8 functions'),('02  Business profiles','7 functions'),('03  Records management','8 functions'),('04  Expense categories','2 functions'),('05  Financial dashboard','8 functions'),('06  Financial analysis','5 functions'),('07  AI interaction','6 functions'),('08  Notifications & alerts','3 functions')]
for i,(title,body) in enumerate(modules):
    node(.65+(i%4)*3.12,2.05+(i//4)*1.72,2.82,1.39,title,body)
text(.65,5.98,12,.8,'47 functions connect record capture, financial monitoring and decision support.',21,GREEN,True)
finish()

groups1=[('Account management',['Register Account','Confirm Email Address','Log In','Recover Password','View Profile','Update Profile / Photo','Log Out','Delete Account']),('Business profiles',['Create Business Profile','View Business Profile','Update Business Profile','Manage Multiple Business Profiles','Set Available Business Funds','Set Expected Monthly Expenses','Set Operating Days']),('Records management',['Add Expense Records','Add Sales Reference Records','Scan Receipts Using OCR','Review and Confirm Scanned Items','Import CSV Records','Manage Duplicate Records','Search and Filter Records','Edit or Delete Records']),('Expense categories',['Create Expense Category','View Expense Category'])]
groups2=[('Financial dashboard',['View Financial Summary','View Available Business Funds','View Sales Reference Summary','View Expense Summary','View Expense Distribution','View Records Needing Review','View Recovery Status Overview','View Cashflow Trend']),('Financial analysis',['Expense Behavior Analysis','Spending-Impact Assessment','Target-Based Recovery Insight','View Unusual Findings','Review Recurring Expense Patterns']),('AI interaction',['Ask Finsight (Explain Financial Results)','View AI Conversation History','Suggest Expense Categories','Clarify User Inputs','Interpret Financial Scenarios','Generate Plain-Language Summaries']),('Notifications & alerts',['View Notifications','Mark Notification as Read','Mark All Notifications as Read'])]
for title,groups,page in [('FDD: setup and record capture',groups1,'p. 58 • Figure 4.2'),('FDD: monitoring and decision support',groups2,'p. 59 • Figure 4.3')]:
    start(title,'Chapter 3',page,'Editable redraw of the manuscript FDD branches. Read branch names selectively and explain the workflow; do not read every leaf aloud. Full original figure is in the appendix.')
    for i,(heading,items) in enumerate(groups):
        xx=.65+i*3.12
        box(xx,1.97,2.82,.79,GREEN)
        text(xx+.13,2.11,2.56,.54,heading,15,WHITE,True)
        yy=3.02
        for item in items:
            ls=wrap(item,2.52,13)
            text(xx+.12,yy,2.56,len(ls)*.214+.06,item,13)
            yy+=len(ls)*.214+.09
            if yy>6.85: raise ValueError('FDD overflow: '+heading)
    finish()

start('Database design: core relationships','Chapter 3','p. 103 • Figure 47','Simplified core ERD, redrawn for presentation. 1 → many labels describe the parent-to-child cardinality. This is a selected view, not the full physical schema. One owner may have multiple profiles; each profile scopes its records. Supabase Auth stores credentials, linked through authId.')
for a,b,c,d in [(3.1,3.53,4.1,3.53),(7.1,3.53,8.15,2.45),(7.1,3.53,8.15,4.58),(5.6,4.35,5.6,5.1),(10.1,3.2,10.1,3.85)]:line(a,b,c,d,GREEN)
node(.65,2.7,2.45,1.65,'User','userId (PK)\nauthId → Supabase Auth')
node(4.1,2.7,3,1.65,'BusinessProfile','businessProfileId (PK)\nuserId (FK)',True)
node(8.15,1.9,4.45,1.3,'ExpenseCategory','expenseCategoryId (PK) • businessProfileId (FK)')
node(8.15,3.85,4.45,1.58,'ExpenseRecord','expenseRecordId (PK)\nbusinessProfileId • expenseCategoryId (FKs)')
node(4.1,5.1,3,1.35,'SalesReferenceRecord','salesReferenceRecordId (PK)\nbusinessProfileId (FK)')
text(3.2,3.1,.8,.3,'1 → many',10,GREEN)
text(7.1,2.62,1.1,.3,'1 → many',10,GREEN)
text(7.14,4.23,.9,.3,'1 → many',10,GREEN)
text(5.75,4.63,1,.3,'1 → many',10,GREEN)
text(10.24,3.42,1,.3,'1 → many',10,GREEN)
text(.65,6.58,12,.27,'PK = primary key   •   FK = foreign key   •   Selected relationships; full ERD in appendix',12,MUTED)
finish()

start('Database design: capture and analysis','Chapter 3','p. 103 • Figure 47','Selected record-provenance and analysis entities from the manuscript ERD. Each row describes the relations shown. Additional operational tables exist in the implementation; the complete physical schema is not reproduced here.')
rows=[('Capture evidence','ReceiptScan → ReceiptScanPage / ReceiptScanItem / ReceiptFieldCorrection','Images, extracted items and owner corrections remain traceable.'),('Import provenance','CSVImportBatch → ExpenseRecord / SalesReferenceRecord','Imported records retain their source batch and review state.'),('Analysis evidence','ExpenseRecord → AnomalyFinding; category → CategoryStatistics / RecurringPattern','Findings and patterns point back to the business and supporting records.'),('Owner awareness','User / BusinessProfile → Notification / AIInteraction','Notifications and AI exchanges remain scoped to the owner and business.')]
for i,(head,rel,body) in enumerate(rows):
    yy=1.98+i*1.2
    text(.65,yy,2.6,.6,head,18,GREEN,True)
    text(3.45,yy,9.1,.58,rel,17,INK,True)
    text(3.45,yy+.64,9.1,.43,body,15,MUTED)
    if i<3:line(.65,yy+1.06,12.65,yy+1.06)
finish()

start('Technology stack','Chapter 3','pp. 132–134, 186','Describe the current implementation, reconciling inconsistent earlier manuscript passages. Mobile custom native receipt capture requires a native Expo build, not Expo Go alone. Statistical rules are TypeScript; the optional Python/scikit-learn Isolation Forest is shadow-only and does not replace user-visible checks.')
stack=[('Web client','React • Vite • Tailwind CSS • TypeScript'),('Android client','React Native • Expo • native camera / document capture'),('Application API','Node.js • Express • TypeScript • Prisma ORM'),('Data services','Supabase PostgreSQL • Supabase Auth • Supabase Storage'),('Receipt recognition & AI','Gemini • server-side Tesseract.js / Sharp • OpenRouter AI fallback'),('Analysis & deployment','TypeScript z-score / IQR • optional shadow Isolation Forest\nDocker Compose • nginx • TLS')]
for i,(a,b) in enumerate(stack):
    yy=1.94+i*.79
    if i%2==0:box(.65,yy,12,.76,MINT)
    text(.81,yy+.15,3,.43,a,17,GREEN,True)
    text(4.1,yy+.13,8.25,.62,b,16)
finish()

start('From a receipt to a financial explanation','Chapter 3','pp. 58–59, 186','Clarify that capturing a document image is different from recognizing its text. The owner confirms the reading before records are finalized. Financial calculations come from the application; the AI only puts those figures into words. A checker compares every figure in a reply with the records: an unmatched figure gets one repair attempt, then the sentence is removed and the owner is told. "How Fin got this" under each answer shows the period used and the lookups that ran. Do not quote accuracy percentages; the checker tests use mocked model replies. Diagram is an explanatory summary of the implemented flow.')
flow=[('Capture','Camera, gallery\nor CSV import'),('Extract & review','Read receipt details;\ncorrect missing values'),('Confirm & save','Owner confirms;\nretain source evidence'),('Analyze','Amounts, patterns,\nspending and targets'),('Explain','Dashboard, alerts\nand Ask FinSight')]
for i,(a,b) in enumerate(flow):
    xx=.65+i*2.51
    if i<4:line(xx+2.2,3.46,xx+2.51,3.46,GREEN,2)
    node(xx,2.56,2.2,2.18,a,b,i==4)
text(.65,5.65,12,1.0,'The owner reviews the evidence and makes the financial decision.',27,GREEN,True)
finish()

start('Network design','Chapter 3','pp. 185–186 • Figure 69','Simplified deployment design based on the manuscript implementation network. This does not claim the hosted environment was checked today. nginx is the HTTPS entry point. Clients also contact Supabase Auth for sign-in. Application table access remains server-mediated; deny-all RLS blocks direct client access. Receipt and jobs workers use durable database queues; optional Isolation Forest remains shadow-only. Monitoring/backup are omitted from this simplified view but appear in the manuscript network; in the implementation, errors are reported to Sentry and the database is backed up nightly, encrypted, to off-site storage. The backend requires a verified TLS connection to the hosted database.')
line(3.25,2.89,4.32,3.28,GREEN,2);line(3.25,5.0,4.32,3.28,GREEN,2)
line(7.8,3.28,9.05,2.88,GREEN,2);line(7.8,4.95,9.05,5.05,GREEN,2)
node(.65,2.18,2.6,1.55,'Web client','Browser • React / Vite')
node(.65,4.23,2.6,1.55,'Android client','React Native / Expo APK')
box(4.32,1.94,3.48,4.57,MINT)
text(4.5,2.13,3.1,.4,'Application environment',16,GREEN,True)
node(4.52,2.77,3.08,1.08,'nginx + Express API','HTTPS • authentication • rate limits',True)
node(4.52,4.17,3.08,1.83,'Receipt + jobs workers','Receipt recognition\nCSV / analysis / clean-up\nDurable PostgreSQL queues')
node(9.05,2.18,3.6,1.8,'Supabase','Auth • PostgreSQL • Storage\nTLS • ownership isolation\nDeny-all application-table RLS')
node(9.05,4.48,3.6,1.73,'AI / optional services','Gemini • OpenRouter fallback\nOptional shadow ML worker')
text(3.34,2.35,.9,.35,'HTTPS',10,GREEN,True)
text(.65,6.5,12,.32,'Owner-only application access  •  Direct client application-table access is denied',15,GREEN,True)
finish()

start('Project roadmap: 2027','Chapter 3','pp. 220–221 • Figure 70','This is the manuscript’s proposed future roadmap, not completed work. Each phase depends on resources, user needs and evaluation findings. Describe Q1 January, Q2 April, Q3 July and Q4 October as the four quarterly milestones.')
quarters=[('Q1  /  January','Monitor & stabilize','Review errors and uptime\nObserve daily workflows\nCollect pilot feedback'),('Q2  /  April','Refine & validate','Simplify key workflows\nEvaluate receipts and analysis\nMeasure performance'),('Q3  /  July','Assess future features','Study offline synchronization\nAssess platform expansion\nRepeat regression tests'),('Q4  /  October','Assess wider adoption','Review pilot evidence\nContinue user guidance\nPrioritize maintenance')]
line(.8,2.16,12.4,2.16,GREEN,2)
for i,(q,head,body) in enumerate(quarters):
    xx=.65+i*3.12
    box(xx,2.06,.18,.18,AMBER)
    text(xx,2.65,2.8,.42,q,17,GREEN,True)
    text(xx,3.34,2.8,.9,head,22,INK,True)
    text(xx,4.52,2.8,1.65,body,17)
text(.65,6.52,12,.3,'Proposed milestones; implementation depends on validation, priority and available resources.',13,MUTED)
finish()

start('Conclusions','Conclusions','pp. 223–224','Summarize the manuscript conclusions. Selected documented tests support evaluated functions, not universal reliability or actual increases in profit. Alpha testing was favorable, with several criteria rated Good and therefore still open to improvement.')
bullets(['FinSight brings expense and sales reference records into one monitoring platform.',
'The documented tests support selected capture, analysis, dashboard and notification workflows.',
'Spending-impact and recovery views help owners interpret their recorded financial position.',
'AI explanations support understanding; owners retain responsibility for decisions.',
'Actual business use is still needed to evaluate usability, adoption and practical value.'],size=22,gap=.94)
finish()

start('Recommendations: improve everyday use','Recommendations','pp. 224–225','These recommendations summarize the manuscript. Focus first on improvements supported by the alpha results and user observations, including the criteria rated Good. Do not describe proposals as already completed.')
recs=[('Simpler workflows','Reduce friction in expense entry, receipt confirmation, CSV import and navigation.'),('Clearer explanations','Use plain terms for available funds, sales references, spending impact and recovery targets.'),('Accessible interaction','Evaluate readability, interface flexibility and user preferences with intended users.'),('Measured performance','Test record lists, CSV imports, receipt processing, analysis and AI response times.')]
for i,(a,b) in enumerate(recs):
    yy=1.97+i*1.2
    text(.65,yy,3,.7,a,21,GREEN,True)
    text(4,yy,8.5,.9,b,21)
finish()
start('Recommendations: strengthen the evidence','Recommendations','pp. 224–225','Representative receipt and reviewed-transaction datasets are needed. Hardware checks cannot be replaced by mocked tests. The manuscript acceptance matrix has blank signature/date fields; completing formal sign-off remains a recommendation. Offline synchronization and extra platforms are future scope decisions.')
bullets(['Evaluate OCR with varied receipts and manually verified fields.',
'Evaluate unusual and recurring findings against reviewed transaction datasets.',
'Check financial calculations and AI explanations together, including incomplete-data scenarios.',
'Review account controls, deletion and separation between business profiles.',
'Complete formal acceptance and pilot use with small business owners.',
'Prioritize offline synchronization and additional platforms only when evidence supports them.'],size=19,gap=.79)
finish()

start('System demonstration','Live demonstration','Manuscript workflows', 'Switch from the slides to the running system. Suggested sequence: use an approved synthetic demonstration account; select a business; create a record or scan a receipt and confirm the reading; review the dashboard, including Monthly expenses; open a flagged expense and press Explain this flag to show the usual range and the rule; simulate a purchase in Spending Impact; inspect recovery targets; open Ask FinSight, tap one of the page’s suggested questions, then open How Fin got this. Optional: ask the same question in English and in Taglish to show both use the same dates, and run npm run demo:ai-checks in backend/ to show the checker catching a wrong figure (labelled demo mode, not live accuracy). Before the demo: keep failed or partial CSV sales imports out of the demo data, since they are still counted; if the chat gets stuck after an error, sign out and back in. Recovery Target’s chat figures are month to date even if the page shows another month. Do not display real personal or financial data. No video is embedded.',True)
text(.65,2.05,11.6,.7,'Follow one record from capture to decision support.',28,WHITE,True)
demo=['Select the active business profile','Add, scan or import a financial record','Review summaries and flagged records','Explore spending impact and recovery targets','Ask FinSight to explain the result']
for i,item in enumerate(demo):
    text(.7,3.15+i*.61,.5,.37,f'{i+1:02}',17,AMBER,True)
    text(1.4,3.15+i*.61,10.8,.4,item,20,WHITE)
finish()

# Appendix originals preserve the actual manuscript diagrams for panel questions.
for title,filename,source in [
    ('Original FDD: setup and record capture','figure-69-0.png','p. 58 • Figure 4.2'),
    ('Original FDD: monitoring and insights','figure-70-0.png','p. 59 • Figure 4.3'),
    ('Complete manuscript ERD','figure-114-0.png','p. 103 • Figure 47')]:
    start(title,'Appendix',source,'Original diagram extracted from the supplied manuscript, unchanged. Use during panel questions. This is the manuscript schema snapshot; source implementation includes additional operational entities. Main slides contain readable selected relationship views.')
    box(.57,1.87,12.2,4.96,WHITE)
    picture(OUT/'assets'/filename,.64,1.93,12.05,4.84)
    finish()

P.save(OUT/'FinSight_Oral_Defense.pptx')
(OUT/'slide-manifest.json').write_text(json.dumps(slides,indent=2,ensure_ascii=False),encoding='utf-8')
notes=[]
for i,s in enumerate(P.slides):
    notes.append(f'SLIDE {i+1:02}: {slides[i]["title"]}\n{s.notes_slide.notes_text_frame.text}\n')
(OUT/'Presenter_Notes.txt').write_text('\n'.join(notes),encoding='utf-8')
# Contact sheets use the same coordinates and manually wrapped text as the PPTX.
for batch in range(math.ceil(len(slides)/6)):
    subset=range(batch*6,min((batch+1)*6,len(slides)))
    sheet=Image.new('RGB',(1600,3*470),'#DFE6DF')
    for j,i in enumerate(subset):
        im=Image.open(OUT/'previews'/f'{i+1:02}.png').resize((780,439),Image.Resampling.LANCZOS)
        sheet.paste(im,(10+(j%2)*800,10+(j//2)*470))
    sheet.save(OUT/f'contact-sheet-{batch+1}.jpg',quality=90)
print(f'Created {len(slides)} slides: {OUT / "FinSight_Oral_Defense.pptx"}')
