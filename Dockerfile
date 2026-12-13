FROM public.ecr.aws/lambda/nodejs:24
COPY package.json package-lock.json ${LAMBDA_TASK_ROOT}/
RUN npm ci
COPY tsconfig.json tsconfig.lambda.json ${LAMBDA_TASK_ROOT}/
COPY server/ ${LAMBDA_TASK_ROOT}/server/
RUN npm run build:lambda && cp -R .certify/lambda-js/server/. server/ && npm prune --omit=dev
CMD ["server/aws.apiHandler"]
