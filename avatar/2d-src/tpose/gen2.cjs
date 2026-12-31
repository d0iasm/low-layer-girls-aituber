// node gen.cjs <input.jpg> <output.jpg> <size 1K|2K|4K> <prompt file>
const fs=require("fs");const [inp,out,size,pf]=process.argv.slice(2);const key=process.env.GEMINI_API_KEY;
const img={inlineData:{mimeType:"image/jpeg",data:fs.readFileSync(inp).toString("base64")}};
(async()=>{for(let attempt=0;attempt<3;attempt++){const r=await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-image:generateContent",{method:"POST",headers:{"x-goog-api-key":key,"content-type":"application/json"},body:JSON.stringify({contents:[{parts:[img,{text:fs.readFileSync(pf,"utf8")}]}],generationConfig:{responseModalities:["IMAGE"],imageConfig:{aspectRatio:process.env.ASPECT||"3:4",imageSize:size}}})});
const j=await r.json();if(!r.ok){console.log(out,"ERR",r.status,JSON.stringify(j).replaceAll(key,"***").slice(0,300));continue}
const p=(j.candidates?.[0]?.content?.parts||[]).find(p=>p.inlineData);if(!p){console.log(out,"no image");continue}
fs.writeFileSync(out,Buffer.from(p.inlineData.data,"base64"));console.log(out,"ok");return}})();
