@echo off
title Learniq app - is window ko band mat karo
cd /d "%~dp0"
echo Learniq chalu ho raha hai. Browser apne aap khulega.
echo Jab tak kaam karna hai, ye window khuli rakho.
call npm run dev -- --open
echo.
echo App band ho gaya. Upar koi error ho to uska screenshot bhejo.
pause
